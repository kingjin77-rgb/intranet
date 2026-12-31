/**
 * Claude가 쓰는 도구 9종 등록
 * ------------------------------------------------------------
 * 도구 이름은 모두 dart_ 로 시작합니다. 전부 「읽기 전용」입니다(DART에는 쓰기 기능이 없습니다).
 */
import { McpServer } from "npm:@modelcontextprotocol/server@2.6.0";
import * as z from "npm:zod@4.6.7/v4";
import { CHARACTER_LIMIT, dartJson, DartError, loadDocument, looseFinder, mdRow, searchCorps, selfTestDart } from "./dart.ts";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

// ───────────── 공통 입력 항목 ─────────────
const CorpCode = z.string().regex(/^\d{8}$/, "고유번호는 숫자 8자리입니다").describe("DART 고유번호 8자리(종목코드 아님). 모르면 dart_search_company 로 먼저 찾으세요. 예: '00126380'");
const Year = (from: number) => z.number().int().min(from).max(2100).describe(`사업연도 4자리(${from}년 이후 제공). 예: 2025`);
const REPORT_CODES = { annual: "11011", half: "11012", q1: "11013", q3: "11014" } as const;
const REPORT_NAMES: Record<string, string> = { "11011": "사업보고서", "11012": "반기보고서", "11013": "1분기보고서", "11014": "3분기보고서" };
const Report = z
  .enum(["annual", "half", "q1", "q3"])
  .default("annual")
  .describe("보고서 종류: annual=사업보고서(연간), half=반기보고서, q1=1분기보고서, q3=3분기보고서");
const Format = z.enum(["markdown", "json"]).default("markdown").describe("markdown=읽기 좋은 표, json=원자료 전체");

type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });
const json = (data: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data });
const fail = (e: unknown): ToolResult => ({
  isError: true,
  content: [{ type: "text", text: e instanceof DartError ? e.message : `처리 중 오류가 발생했습니다: ${(e as Error)?.message ?? "알 수 없는 오류"}` }],
});

/** 글자 수 상한을 넘으면 「행 수를 줄여서」 맞춥니다(글을 중간에 자르지 않음). */
function fitRows<T>(rows: T[], render: (rows: T[]) => string): { text: string; shown: number } {
  let shown = rows.length;
  let out = render(rows);
  while (shown > 1 && out.length > CHARACTER_LIMIT) {
    shown = Math.ceil(shown / 2);
    out = render(rows.slice(0, shown));
  }
  return { text: out, shown };
}

const NO_FIN_DATA =
  "조회된 데이터가 없습니다. 이 재무 API는 상장법인과 「사업보고서 제출대상 & IFRS 적용」 비상장법인만 제공합니다. " +
  "감사보고서만 내는 비상장사는 ① dart_search_filings 에 pblntf_ty='F' 로 감사보고서를 찾고 ② dart_get_document 로 원문의 재무제표를 읽으세요. " +
  "연도·보고서 종류가 아직 제출 전인지도 확인하세요.";

// ───────────── 정기보고서 주요정보 30종 (DART 개발가이드 DS002) ─────────────
// 형식: 항목이름: [API 이름, 한글 제목, "응답키:한글명,..."]
const REPORT_ITEMS: Record<string, [string, string, string]> = {
  total_shares: ["stockTotqySttus", "주식의 총수 현황", "se:구분,isu_stock_totqy:발행할 주식의 총수,now_to_isu_stock_totqy:현재까지 발행한 주식의 총수,now_to_dcrs_stock_totqy:현재까지 감소한 주식의 총수,redc:감자,profit_incnr:이익소각,rdmstk_repy:상환주식의 상환,etc:기타,istc_totqy:발행주식의 총수,tesstk_co:자기주식수,distb_stock_co:유통주식수"],
  treasury_stock: ["tesstkAcqsDspsSttus", "자기주식 취득 및 처분 현황", "acqs_mth1:취득방법 대분류,acqs_mth2:취득방법 중분류,acqs_mth3:취득방법 소분류,stock_knd:주식 종류,bsis_qy:기초 수량,change_qy_acqs:취득,change_qy_dsps:처분,change_qy_incnr:소각,trmend_qy:기말 수량,rm:비고"],
  dividends: ["alotMatter", "배당에 관한 사항", "se:구분,stock_knd:주식 종류,thstrm:당기,frmtrm:전기,lwfr:전전기"],
  capital_changes: ["irdsSttus", "증자(감자) 현황", "isu_dcrs_de:발행(감소)일자,isu_dcrs_stle:형태,isu_dcrs_stock_knd:주식 종류,isu_dcrs_qy:수량,isu_dcrs_mstvdv_fval_amount:주당 액면가액,isu_dcrs_mstvdv_amount:주당 가액"],
  debt_securities_issued: ["detScritsIsuAcmslt", "채무증권 발행실적", "isu_cmpny:발행회사,scrits_knd_nm:증권종류,isu_mth_nm:발행방법,isu_de:발행일자,facvalu_totamt:권면총액,intrt:이자율,evl_grad_instt:평가등급(평가기관),mtd:만기일,repy_at:상환여부,mngt_cmpny:주관회사"],
  cp_outstanding: ["entrprsBilScritsNrdmpBlce", "기업어음증권 미상환 잔액", "remndr_exprtn1:잔여만기,remndr_exprtn2:잔여만기2,de10_below:10일 이하,de10_excess_de30_below:10~30일,de30_excess_de90_below:30~90일,de90_excess_de180_below:90~180일,de180_excess_yy1_below:180일~1년,yy1_excess_yy2_below:1~2년,yy2_excess_yy3_below:2~3년,yy3_excess:3년 초과,sm:합계"],
  short_term_bonds_outstanding: ["srtpdPsndbtNrdmpBlce", "단기사채 미상환 잔액", "remndr_exprtn1:잔여만기,remndr_exprtn2:잔여만기2,de10_below:10일 이하,de10_excess_de30_below:10~30일,de30_excess_de90_below:30~90일,de90_excess_de180_below:90~180일,de180_excess_yy1_below:180일~1년,sm:합계,isu_lmt:발행 한도,remndr_lmt:잔여 한도"],
  corporate_bonds_outstanding: ["cprndNrdmpBlce", "회사채 미상환 잔액", "remndr_exprtn1:잔여만기,remndr_exprtn2:잔여만기2,yy1_below:1년 이하,yy1_excess_yy2_below:1~2년,yy2_excess_yy3_below:2~3년,yy3_excess_yy4_below:3~4년,yy4_excess_yy5_below:4~5년,yy5_excess_yy10_below:5~10년,yy10_excess:10년 초과,sm:합계"],
  hybrid_securities_outstanding: ["newCaplScritsNrdmpBlce", "신종자본증권 미상환 잔액", "remndr_exprtn1:잔여만기,remndr_exprtn2:잔여만기2,yy1_below:1년 이하,yy1_excess_yy5_below:1~5년,yy5_excess_yy10_below:5~10년,yy10_excess_yy15_below:10~15년,yy15_excess_yy20_below:15~20년,yy20_excess_yy30_below:20~30년,yy30_excess:30년 초과,sm:합계"],
  contingent_capital_outstanding: ["cndlCaplScritsNrdmpBlce", "조건부 자본증권 미상환 잔액", "remndr_exprtn1:잔여만기,remndr_exprtn2:잔여만기2,yy1_below:1년 이하,yy1_excess_yy2_below:1~2년,yy2_excess_yy3_below:2~3년,yy3_excess_yy4_below:3~4년,yy4_excess_yy5_below:4~5년,yy5_excess_yy10_below:5~10년,yy10_excess_yy20_below:10~20년,yy20_excess_yy30_below:20~30년,yy30_excess:30년 초과,sm:합계"],
  public_offering_fund_use: ["pssrpCptalUseDtls", "공모자금의 사용내역", "se_nm:구분,tm:회차,pay_de:납입일,pay_amount:납입금액,on_dclrt_cptal_use_plan:신고서상 자금사용 계획,real_cptal_use_sttus:실제 자금사용 현황,rs_cptal_use_plan_useprps:계획(사용용도),rs_cptal_use_plan_prcure_amount:계획(조달금액),real_cptal_use_dtls_cn:실제 내역(내용),real_cptal_use_dtls_amount:실제 내역(금액),dffrnc_occrrnc_resn:차이발생 사유"],
  private_placement_fund_use: ["prvsrpCptalUseDtls", "사모자금의 사용내역", "se_nm:구분,tm:회차,pay_de:납입일,pay_amount:납입금액,cptal_use_plan:자금사용 계획,real_cptal_use_sttus:실제 자금사용 현황,mtrpt_cptal_use_plan_useprps:계획(사용용도),mtrpt_cptal_use_plan_prcure_amount:계획(조달금액),real_cptal_use_dtls_cn:실제 내역(내용),real_cptal_use_dtls_amount:실제 내역(금액),dffrnc_occrrnc_resn:차이발생 사유"],
  auditor_opinion: ["accnutAdtorNmNdAdtOpinion", "회계감사인의 명칭 및 감사의견", "bsns_year:사업연도,adtor:감사인,adt_opinion:감사의견,adt_reprt_spcmnt_matter:감사보고서 특기사항,emphs_matter:강조사항 등,core_adt_matter:핵심감사사항"],
  audit_contracts: ["adtServcCnclsSttus", "감사용역체결현황", "bsns_year:사업연도,adtor:감사인,cn:내용,mendng:보수,tot_reqre_time:총소요시간,adt_cntrct_dtls_mendng:감사계약내역(보수),adt_cntrct_dtls_time:감사계약내역(시간),real_exc_dtls_mendng:실제수행내역(보수),real_exc_dtls_time:실제수행내역(시간)"],
  non_audit_contracts: ["accnutAdtorNonAdtServcCnclsSttus", "회계감사인과의 비감사용역 계약체결 현황", "bsns_year:사업연도,cntrct_cncls_de:계약체결일,servc_cn:용역내용,servc_exc_pd:용역수행기간,servc_mendng:용역보수,rm:비고"],
  outside_directors: ["outcmpnyDrctrNdChangeSttus", "독립(사외)이사 및 그 변동현황", "drctr_co:이사의 수,otcmp_drctr_co:독립(사외)이사 수,apnt:선임,rlsofc:해임,mdstrm_resig:중도퇴임"],
  largest_shareholders: ["hyslrSttus", "최대주주 현황", "nm:성명,relate:관계,stock_knd:주식 종류,bsis_posesn_stock_co:기초 주식 수,bsis_posesn_stock_qota_rt:기초 지분율,trmend_posesn_stock_co:기말 주식 수,trmend_posesn_stock_qota_rt:기말 지분율,rm:비고"],
  largest_shareholder_changes: ["hyslrChgSttus", "최대주주 변동현황", "change_on:변동일,mxmm_shrholdr_nm:최대주주명,posesn_stock_co:소유 주식 수,qota_rt:지분율,change_cause:변동 원인,rm:비고"],
  minority_shareholders: ["mrhlSttus", "소액주주 현황", "se:구분,shrholdr_co:주주수,shrholdr_tot_co:전체 주주수,shrholdr_rate:주주 비율,hold_stock_co:보유 주식수,stock_tot_co:총발행 주식수,hold_stock_rate:보유 주식 비율"],
  executives: ["exctvSttus", "임원 현황", "nm:성명,sexdstn:성별,birth_ym:출생 년월,ofcps:직위,rgist_exctv_at:등기임원 여부,fte_at:상근 여부,chrg_job:담당 업무,main_career:주요 경력,mxmm_shrholdr_relate:최대주주 관계,hffc_pd:재직 기간,tenure_end_on:임기 만료일"],
  employees: ["empSttus", "직원 현황", "fo_bbm:사업부문,sexdstn:성별,rgllbr_co:정규직 수,rgllbr_abacpt_labrr_co:정규직 단시간,cnttk_co:계약직 수,cnttk_abacpt_labrr_co:계약직 단시간,sm:합계,avrg_cnwk_sdytrn:평균 근속연수,fyer_salary_totamt:연간 급여 총액,jan_salary_am:1인평균 급여액,rm:비고"],
  unregistered_executive_pay: ["unrstExctvMendngSttus", "미등기임원 보수현황", "se:구분,nmpr:인원수,fyer_salary_totamt:연간급여 총액,jan_salary_am:1인평균 급여액,rm:비고"],
  director_pay_approved: ["drctrAdtAllMendngSttusGmtsckConfmAmount", "이사·감사 전체의 보수현황(주주총회 승인금액)", "se:구분,nmpr:인원수,gmtsck_confm_amount:주주총회 승인금액,rm:비고,fscl_year:사업연도"],
  director_pay_total: ["hmvAuditAllSttus", "이사·감사 전체의 보수현황(보수지급금액-전체)", "nmpr:인원수,mendng_totamt:보수 총액,jan_avrg_mendng_am:1인 평균 보수액,rm:비고,fscl_year:사업연도"],
  director_pay_by_type: ["drctrAdtAllMendngSttusMendngPymntamtTyCl", "이사·감사 전체의 보수현황(보수지급금액-유형별)", "se:구분,nmpr:인원수,pymnt_totamt:보수총액,psn1_avrg_pymntamt:1인당 평균보수액,rm:비고,fscl_year:사업연도"],
  individual_director_pay: ["hmvAuditIndvdlBySttus", "이사·감사의 개인별 보수현황(5억원 이상, 2026년 4월까지 제출분)", "nm:이름,ofcps:직위,mendng_totamt:보수 총액,mendng_totamt_ct_incls_mendng:보수 총액 비포함 보수"],
  individual_director_pay_v2: ["hmvAuditIndvdlBySttusV2", "이사·감사의 개인별 보수현황(5억원 이상, 2026년 5월 이후 제출분)", "nm:이름,fscl_year:사업연도,ofcps:직위,mendng_totamt:보수 총액,stk_bsd_pd_mendng_totamt_knd:주식기준보상 종류,stk_bsd_pd_mendng_totamt_qty:주식기준보상 수량,stk_bsd_pd_mendng_totamt_amt:주식기준보상 금액,rm:비고"],
  top5_pay: ["indvdlByPay", "개인별 보수지급 금액(5억 이상 상위 5인, 2026년 4월까지 제출분)", "nm:이름,ofcps:직위,mendng_totamt:보수 총액,mendng_totamt_ct_incls_mendng:보수 총액 비포함 보수"],
  top5_pay_v2: ["indvdlByPayV2", "개인별 보수지급 금액(5억 이상 상위 5인, 2026년 5월 이후 제출분)", "nm:이름,fscl_year:사업연도,ofcps:직위,mendng_totamt:보수 총액,stk_bsd_pd_mendng_totamt_knd:주식기준보상 종류,stk_bsd_pd_mendng_totamt_qty:주식기준보상 수량,stk_bsd_pd_mendng_totamt_amt:주식기준보상 금액,rm:비고"],
  investments_in_other_corps: ["otrCprInvstmntSttus", "타법인 출자현황", "inv_prm:법인명,frst_acqs_de:최초 취득일,invstmnt_purps:출자 목적,frst_acqs_amount:최초 취득금액,bsis_blce_qota_rt:기초 지분율,bsis_blce_acntbk_amount:기초 장부가액,incrs_dcrs_acqs_dsps_amount:취득(처분) 금액,incrs_dcrs_evl_lstmn:평가손익,trmend_blce_qota_rt:기말 지분율,trmend_blce_acntbk_amount:기말 장부가액,recent_bsns_year_fnnr_sttus_tot_assets:피출자사 총자산,recent_bsns_year_fnnr_sttus_thstrm_ntpf:피출자사 당기순이익"],
};
const ITEM_KEYS = Object.keys(REPORT_ITEMS) as [string, ...string[]];

const INDICATOR_CODES = { profitability: "M210000", stability: "M220000", growth: "M230000", activity: "M240000" } as const;
const INDICATOR_NAMES = { profitability: "수익성지표", stability: "안정성지표", growth: "성장성지표", activity: "활동성지표" } as const;

const viewer = (rceptNo: string) => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${rceptNo}`;
const ymd = (s: string | undefined) => (s && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : (s ?? ""));

export function registerTools(server: McpServer, info: () => Record<string, unknown>): void {
  // 1 ── 회사 찾기
  server.registerTool(
    "dart_search_company",
    {
      title: "DART 회사 찾기(고유번호)",
      description: `회사명·종목코드로 DART 고유번호(corp_code, 8자리)를 찾습니다. 다른 모든 dart_ 도구는 이 고유번호가 필요하므로 가장 먼저 씁니다.
비상장사(예: 부동산신탁사)도 검색됩니다. 같은 이름의 옛 법인이 섞일 수 있으니 결과가 여럿이면 dart_get_company 로 대표자·주소를 확인하세요.
예: query="한국토지신탁", query="대한토지신탁", query="034830"(종목코드)`,
      inputSchema: z.strictObject({
        query: z.string().min(1).max(100).describe("회사명 일부, 종목코드 6자리, 또는 고유번호 8자리. '(주)'·띄어쓰기는 무시됩니다"),
        listed_only: z.boolean().default(false).describe("true면 상장사(종목코드 있는 회사)만"),
        limit: z.number().int().min(1).max(50).default(15).describe("돌려줄 회사 수"),
        offset: z.number().int().min(0).default(0).describe("건너뛸 개수(다음 쪽 볼 때)"),
        response_format: Format,
      }),
      annotations: READ_ONLY,
    },
    async ({ query, listed_only, limit, offset, response_format }, ctx) => {
      try {
        const r = await searchCorps(query, { listedOnly: listed_only, limit, offset }, ctx.mcpReq.signal);
        const next = offset + r.corps.length;
        const page = { total: r.total, count: r.corps.length, offset, has_more: r.total > next, ...(r.total > next ? { next_offset: next } : {}), companies: r.corps };
        if (response_format === "json") return json(page);
        if (r.corps.length === 0) return text(`'${query}'와 일치하는 회사가 없습니다(전체 ${r.universe.toLocaleString()}개사 중). 이름을 더 짧게 넣어 보세요. 예: '토지신탁'`);
        const lines = [`# '${query}' 회사 검색 결과: ${r.total}건 중 ${r.corps.length}건`, "", mdRow(["고유번호", "회사명", "종목코드", "일치", "정보 변경일"]), mdRow(["---", "---", "---", "---", "---"])];
        for (const c of r.corps) lines.push(mdRow([c.corp_code, c.corp_name, c.stock_code || "(비상장)", c.match, ymd(c.modify_date)]));
        if (page.has_more) lines.push("", `더 보기: offset=${next} 로 다시 호출`);
        return text(lines.join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 2 ── 기업개황
  server.registerTool(
    "dart_get_company",
    {
      title: "DART 기업개황",
      description: "고유번호로 기업개황(정식명칭, 대표자, 법인구분, 법인등록번호, 사업자등록번호, 주소, 홈페이지, 업종코드, 설립일, 결산월)을 조회합니다. 동명 회사 구분, 결산월 확인에 씁니다.",
      inputSchema: z.strictObject({ corp_code: CorpCode, response_format: Format }),
      annotations: READ_ONLY,
    },
    async ({ corp_code, response_format }, ctx) => {
      try {
        const { status, raw } = await dartJson("company", { corp_code }, ctx.mcpReq.signal);
        if (status === "013") return text(`고유번호 ${corp_code} 의 기업개황이 없습니다. dart_search_company 로 번호를 다시 확인하세요.`);
        if (response_format === "json") return json(raw);
        const c = raw as Record<string, string>;
        const cls: Record<string, string> = { Y: "유가증권시장", K: "코스닥", N: "코넥스", E: "기타(비상장 등)" };
        return text(
          [
            `# ${c.corp_name} (${corp_code})`,
            `- 영문명: ${c.corp_name_eng || "-"}`,
            `- 종목명/약칭: ${c.stock_name || "-"} · 종목코드: ${c.stock_code || "(없음)"}`,
            `- 법인구분: ${cls[c.corp_cls] ?? c.corp_cls}`,
            `- 대표자: ${c.ceo_nm || "-"}`,
            `- 법인등록번호: ${c.jurir_no || "-"} · 사업자등록번호: ${c.bizr_no || "-"}`,
            `- 주소: ${c.adres || "-"}`,
            `- 홈페이지: ${c.hm_url || "-"} · 전화: ${c.phn_no || "-"}`,
            `- 업종코드: ${c.induty_code || "-"} · 설립일: ${ymd(c.est_dt)} · 결산월: ${c.acc_mt || "-"}월`,
          ].join("\n"),
        );
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 3 ── 공시 검색
  server.registerTool(
    "dart_search_filings",
    {
      title: "DART 공시 검색",
      description: `회사별·유형별·기간별로 공시 목록을 찾습니다. 결과의 접수번호(rcept_no)를 dart_get_document 에 넣으면 원문을 읽을 수 있습니다.
- corp_code 없이 검색하면 기간은 3개월 이내로 제한됩니다(DART 규칙).
- 비상장사 재무 찾기: pblntf_ty='F'(외부감사관련) + 넉넉한 기간 → 감사보고서 접수번호 확보.
- 정기보고서: pblntf_ty='A', 상세유형 A001 사업보고서 / A002 반기 / A003 분기.
예: corp_code='00126380', bgn_de='20250101', pblntf_ty='A'`,
      inputSchema: z.strictObject({
        corp_code: CorpCode.optional(),
        bgn_de: z.string().regex(/^\d{8}$/).optional().describe("검색 시작 접수일 YYYYMMDD. 생략하면 종료일과 같음(=하루)"),
        end_de: z.string().regex(/^\d{8}$/).optional().describe("검색 종료 접수일 YYYYMMDD. 생략하면 오늘"),
        pblntf_ty: z.enum(["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]).optional().describe("공시유형: A 정기공시, B 주요사항보고, C 발행공시, D 지분공시, E 기타공시, F 외부감사관련, G 펀드공시, H 자산유동화, I 거래소공시, J 공정위공시"),
        pblntf_detail_ty: z.string().regex(/^[A-J]\d{3}$/).optional().describe("공시상세유형. 예: A001 사업보고서, A002 반기보고서, A003 분기보고서, B001 주요사항보고서, F001 감사보고서, F002 연결감사보고서, F004 회계법인사업보고서, D001 주식등의대량보유상황보고서"),
        last_reprt_at: z.enum(["Y", "N"]).default("N").describe("Y=정정 전 보고서는 빼고 최종보고서만"),
        corp_cls: z.enum(["Y", "K", "N", "E"]).optional().describe("법인구분: Y 유가, K 코스닥, N 코넥스, E 기타"),
        sort: z.enum(["date", "crp", "rpt"]).default("date").describe("정렬: date 접수일, crp 회사명, rpt 보고서명"),
        sort_mth: z.enum(["asc", "desc"]).default("desc"),
        page_no: z.number().int().min(1).default(1).describe("쪽 번호"),
        page_count: z.number().int().min(1).max(100).default(30).describe("쪽당 건수(최대 100)"),
        response_format: Format,
      }),
      annotations: READ_ONLY,
    },
    async (a, ctx) => {
      try {
        const { status, list, raw } = await dartJson(
          "list",
          {
            corp_code: a.corp_code, bgn_de: a.bgn_de, end_de: a.end_de, pblntf_ty: a.pblntf_ty, pblntf_detail_ty: a.pblntf_detail_ty,
            last_reprt_at: a.last_reprt_at, corp_cls: a.corp_cls, sort: a.sort, sort_mth: a.sort_mth, page_no: String(a.page_no), page_count: String(a.page_count),
          },
          ctx.mcpReq.signal,
        );
        if (status === "013") return text("조건에 맞는 공시가 없습니다. 기간(bgn_de)을 넓히거나 공시유형 조건을 빼 보세요. corp_code 없이는 3개월까지만 검색됩니다.");
        const total = Number(raw.total_count ?? list.length);
        const totalPage = Number(raw.total_page ?? 1);
        const page = { total_count: total, page_no: a.page_no, total_page: totalPage, has_more: a.page_no < totalPage, filings: list.map((f) => ({ ...f, viewer_url: viewer(f.rcept_no) })) };
        if (a.response_format === "json") return json(page);
        const { text: out, shown } = fitRows(list, (rows) =>
          [
            `# 공시 검색 결과: 총 ${total}건 (${a.page_no}/${totalPage}쪽)`,
            "",
            mdRow(["접수일", "회사", "보고서명", "접수번호", "제출인", "비고"]),
            mdRow(["---", "---", "---", "---", "---", "---"]),
            ...rows.map((f) => mdRow([ymd(f.rcept_dt), f.corp_name, f.report_nm, f.rcept_no, f.flr_nm, f.rm])),
          ].join("\n"),
        );
        const tail = [shown < list.length ? `\n(글자 수 제한으로 ${shown}건만 표시. page_count 를 줄여 다시 호출하세요.)` : "", page.has_more ? `\n다음 쪽: page_no=${a.page_no + 1}` : "", `\n원문 보기: dart_get_document(rcept_no) · 브라우저: ${viewer("접수번호")}`];
        return text(out + tail.join(""));
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 4 ── 주요 재무(여러 회사 비교 가능)
  server.registerTool(
    "dart_get_key_financials",
    {
      title: "DART 주요 재무계정(단일·다중 회사)",
      description: `정기보고서의 주요계정(자산총계, 부채총계, 자본총계, 매출액/영업수익, 영업이익, 당기순이익 등)을 당기·전기·전전기로 조회합니다. 회사를 최대 100개까지 한 번에 넣어 비교할 수 있습니다.
대상: 상장법인 + 사업보고서 제출대상·IFRS 적용 비상장법인, 2015년 이후. 데이터가 없으면 안내에 따라 감사보고서 원문 경로를 쓰세요.
예: corp_codes=['00126380'], bsns_year=2025, report='annual'`,
      inputSchema: z.strictObject({
        corp_codes: z.array(CorpCode).min(1).max(100).describe("고유번호 목록(1~100개)"),
        bsns_year: Year(2015),
        report: Report,
        fs_div: z.enum(["ALL", "CFS", "OFS"]).default("ALL").describe("CFS=연결재무제표만, OFS=개별(별도)재무제표만, ALL=둘 다"),
        response_format: Format,
      }),
      annotations: READ_ONLY,
    },
    async ({ corp_codes, bsns_year, report, fs_div, response_format }, ctx) => {
      try {
        const api = corp_codes.length > 1 ? "fnlttMultiAcnt" : "fnlttSinglAcnt";
        const { status, list } = await dartJson(api, { corp_code: corp_codes.join(","), bsns_year: String(bsns_year), reprt_code: REPORT_CODES[report] }, ctx.mcpReq.signal);
        if (status === "013") return text(NO_FIN_DATA);
        const rows = list.filter((r) => fs_div === "ALL" || r.fs_div === fs_div);
        if (response_format === "json") return json({ bsns_year, report: REPORT_NAMES[REPORT_CODES[report]], count: rows.length, accounts: rows });
        const groups = new Map<string, Record<string, string>[]>();
        for (const r of rows) {
          const k = `${r.corp_code ?? r.stock_code ?? ""}|${r.fs_nm ?? r.fs_div}`;
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k)!.push(r);
        }
        const out = [`# 주요 재무계정 — ${bsns_year}년 ${REPORT_NAMES[REPORT_CODES[report]]}`, "단위: 각 행의 통화(보통 원). 금액은 DART 원문 그대로입니다.", ""];
        for (const [k, g] of groups) {
          const [id, fs] = k.split("|");
          out.push(`## 고유번호 ${id || "-"} · ${fs} (접수번호 ${g[0].rcept_no ?? "-"})`);
          out.push(mdRow(["구분", "계정", `당기 ${g[0].thstrm_nm ?? ""}`, `전기 ${g[0].frmtrm_nm ?? ""}`, `전전기 ${g[0].bfefrmtrm_nm ?? ""}`, "통화"]));
          out.push(mdRow(["---", "---", "---", "---", "---", "---"]));
          for (const r of g) out.push(mdRow([r.sj_nm, r.account_nm, r.thstrm_amount, r.frmtrm_amount, r.bfefrmtrm_amount, r.currency]));
          out.push("");
        }
        if (rows.length === 0) out.push(`fs_div='${fs_div}' 에 해당하는 행이 없습니다. fs_div='ALL' 로 다시 시도하세요.`);
        return text(out.join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 5 ── 전체 재무제표
  server.registerTool(
    "dart_get_full_financials",
    {
      title: "DART 전체 재무제표(단일 회사)",
      description: `한 회사의 XBRL 재무제표 전체 계정과목을 조회합니다(재무상태표 BS, 손익계산서 IS, 포괄손익계산서 CIS, 현금흐름표 CF, 자본변동표 SCE).
세부 계정(예: 신탁보수, 수수료수익, 대손충당금, 차입부채)이 필요할 때 씁니다. account_filter 로 계정명을 걸러 양을 줄이세요.
연결(CFS)이 없으면 개별(OFS)로 다시 조회하세요. 대상·기간은 dart_get_key_financials 와 같습니다.`,
      inputSchema: z.strictObject({
        corp_code: CorpCode,
        bsns_year: Year(2015),
        report: Report,
        fs_div: z.enum(["CFS", "OFS"]).default("CFS").describe("CFS=연결재무제표, OFS=개별(별도)재무제표"),
        statements: z.array(z.enum(["BS", "IS", "CIS", "CF", "SCE"])).min(1).default(["BS", "IS", "CIS"]).describe("가져올 재무제표 종류"),
        account_filter: z.string().max(50).optional().describe("계정명에 이 글자가 들어간 행만. 예: '수수료', '신탁'"),
        limit: z.number().int().min(1).max(500).default(200).describe("돌려줄 행 수"),
        offset: z.number().int().min(0).default(0).describe("건너뛸 행 수"),
        response_format: Format,
      }),
      annotations: READ_ONLY,
    },
    async ({ corp_code, bsns_year, report, fs_div, statements, account_filter, limit, offset, response_format }, ctx) => {
      try {
        const { status, list } = await dartJson("fnlttSinglAcntAll", { corp_code, bsns_year: String(bsns_year), reprt_code: REPORT_CODES[report], fs_div }, ctx.mcpReq.signal);
        if (status === "013") return text(`${NO_FIN_DATA}\n(fs_div='${fs_div}' 로 조회했습니다. 연결재무제표가 없는 회사는 fs_div='OFS' 로 다시 시도하세요.)`);
        const all = list.filter((r) => statements.includes(r.sj_div as "BS") && (!account_filter || (r.account_nm ?? "").includes(account_filter)));
        const pageRows = all.slice(offset, offset + limit);
        const render = (rows: Record<string, string>[]) => {
          const next = offset + rows.length;
          const meta = { total: all.length, count: rows.length, offset, has_more: all.length > next, ...(all.length > next ? { next_offset: next } : {}) };
          if (response_format === "json") return JSON.stringify({ ...meta, bsns_year, fs_div, accounts: rows }, null, 2);
          const out = [`# 전체 재무제표 — ${bsns_year}년 ${REPORT_NAMES[REPORT_CODES[report]]} · ${fs_div === "CFS" ? "연결" : "개별"} (고유번호 ${corp_code})`, `행 ${all.length}개 중 ${offset + 1}~${next} · 접수번호 ${rows[0]?.rcept_no ?? "-"} · 통화 ${rows[0]?.currency ?? "-"}`, ""];
          let cur = "";
          for (const r of rows) {
            if (r.sj_nm !== cur) {
              cur = r.sj_nm;
              out.push("", `## ${cur}`, mdRow(["계정", `당기 ${r.thstrm_nm ?? ""}`, `전기 ${r.frmtrm_nm ?? ""}`, `전전기 ${r.bfefrmtrm_nm ?? ""}`]), mdRow(["---", "---", "---", "---"]));
            }
            const name = r.sj_div === "SCE" && r.account_detail && r.account_detail !== "-" ? `${r.account_nm} [${r.account_detail}]` : r.account_nm;
            out.push(mdRow([name, r.thstrm_amount || r.thstrm_add_amount, r.frmtrm_amount || r.frmtrm_q_amount || r.frmtrm_add_amount, r.bfefrmtrm_amount]));
          }
          if (meta.has_more) out.push("", `더 보기: offset=${next} 로 다시 호출`);
          return out.join("\n");
        };
        if (all.length === 0) return text(`조건에 맞는 계정이 없습니다(전체 ${list.length}행). statements 또는 account_filter 를 바꿔 보세요.`);
        const fitted = fitRows(pageRows, render);
        if (response_format === "json") return { content: [{ type: "text", text: fitted.text }], structuredContent: JSON.parse(fitted.text) };
        return text(fitted.text);
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 6 ── 재무지표
  server.registerTool(
    "dart_get_financial_indicators",
    {
      title: "DART 주요 재무지표(단일·다중 회사)",
      description: `DART가 계산해 둔 재무지표를 조회합니다. category: profitability 수익성(영업이익률·ROE 등), stability 안정성(부채비율·유동비율 등), growth 성장성, activity 활동성.
2023년 3분기 보고서 이후만 제공됩니다. 여러 회사를 넣으면 회사 간 비교가 됩니다.`,
      inputSchema: z.strictObject({
        corp_codes: z.array(CorpCode).min(1).max(100).describe("고유번호 목록(1~100개)"),
        bsns_year: Year(2023),
        report: Report,
        category: z.enum(["profitability", "stability", "growth", "activity"]).describe("지표 분류"),
        response_format: Format,
      }),
      annotations: READ_ONLY,
    },
    async ({ corp_codes, bsns_year, report, category, response_format }, ctx) => {
      try {
        const api = corp_codes.length > 1 ? "fnlttCmpnyIndx" : "fnlttSinglIndx";
        const { status, list } = await dartJson(api, { corp_code: corp_codes.join(","), bsns_year: String(bsns_year), reprt_code: REPORT_CODES[report], idx_cl_code: INDICATOR_CODES[category] }, ctx.mcpReq.signal);
        if (status === "013") return text(`재무지표가 없습니다. 이 API는 2023년 3분기 이후 정기보고서만 제공합니다. ${NO_FIN_DATA}`);
        if (response_format === "json") return json({ bsns_year, category: INDICATOR_NAMES[category], count: list.length, indicators: list });
        const out = [`# ${INDICATOR_NAMES[category]} — ${bsns_year}년 ${REPORT_NAMES[REPORT_CODES[report]]}`, "", mdRow(["고유번호", "결산기준일", "지표", "값"]), mdRow(["---", "---", "---", "---"])];
        for (const r of list) out.push(mdRow([r.corp_code, r.stlm_dt, r.idx_nm, r.idx_val]));
        return text(out.join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 7 ── 정기보고서 주요정보 30종
  server.registerTool(
    "dart_get_report_item",
    {
      title: "DART 정기보고서 주요정보(30종)",
      description: `사업·반기·분기보고서 안의 항목을 표로 조회합니다(사업보고서 제출 회사만). item 목록:
${ITEM_KEYS.map((k) => `- ${k}: ${REPORT_ITEMS[k][1]}`).join("\n")}
자주 쓰는 것: auditor_opinion(감사인·감사의견), largest_shareholders(최대주주), employees(직원·급여), executives(임원), dividends(배당), investments_in_other_corps(타법인 출자).`,
      inputSchema: z.strictObject({ item: z.enum(ITEM_KEYS).describe("조회할 항목"), corp_code: CorpCode, bsns_year: Year(2015), report: Report, response_format: Format }),
      annotations: READ_ONLY,
    },
    async ({ item, corp_code, bsns_year, report, response_format }, ctx) => {
      try {
        const [api, title, spec] = REPORT_ITEMS[item];
        const { status, list } = await dartJson(api, { corp_code, bsns_year: String(bsns_year), reprt_code: REPORT_CODES[report] }, ctx.mcpReq.signal);
        if (status === "013") return text(`'${title}' 데이터가 없습니다. 사업보고서를 내지 않는 회사이거나 해당 연도·보고서가 아직 없습니다. dart_search_filings(pblntf_ty='A') 로 제출 여부를 확인하세요.`);
        if (response_format === "json") return json({ item, title, bsns_year, count: list.length, rows: list });
        const cols = spec.split(",").map((p) => p.split(":") as [string, string]);
        const { text: out, shown } = fitRows(list, (rows) =>
          [`# ${title} — ${list[0]?.corp_name ?? corp_code} ${bsns_year}년 ${REPORT_NAMES[REPORT_CODES[report]]}`, `접수번호 ${list[0]?.rcept_no ?? "-"} · 결산기준일 ${list[0]?.stlm_dt ?? "-"}`, "", mdRow(cols.map((c) => c[1])), mdRow(cols.map(() => "---")), ...rows.map((r) => mdRow(cols.map((c) => r[c[0]])))].join("\n"),
        );
        return text(shown < list.length ? `${out}\n\n(글자 수 제한으로 ${list.length}행 중 ${shown}행만 표시. 전체는 response_format='json')` : out);
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 8 ── 공시 원문 읽기
  server.registerTool(
    "dart_get_document",
    {
      title: "DART 공시 원문 읽기",
      description: `접수번호(rcept_no)로 공시서류 원본을 내려받아 글로 바꿔 줍니다(표는 '칸 | 칸'). 감사보고서만 내는 비상장사의 재무제표·주석, 사업보고서의 사업 내용·수주 현황 등을 읽을 때 씁니다.
사용법: ① 처음엔 rcept_no 만 넣어 목차(outline)와 첨부 파일 목록을 봅니다. ② find='재무상태표' 처럼 찾을 말을 넣어 위치(offset)를 찾습니다. ③ offset 을 넣어 그 부분을 읽습니다.
ZIP에 파일이 여럿이면(예: 사업보고서 + 감사보고서) file 로 고릅니다.`,
      inputSchema: z.strictObject({
        rcept_no: z.string().regex(/^\d{14}$/, "접수번호는 숫자 14자리입니다").describe("접수번호 14자리. dart_search_filings 결과에 있습니다"),
        file: z.string().max(100).optional().describe("ZIP 안의 파일 이름(일부만 써도 됨). 생략하면 본문 파일"),
        find: z.string().trim().min(1).max(50).optional().describe("찾을 말(띄어쓰기는 무시하고 찾음). 넣으면 본문 대신 그 말이 나오는 위치와 앞뒤 글을 돌려줍니다"),
        offset: z.number().int().min(0).default(0).describe("읽기 시작할 글자 위치"),
        max_chars: z.number().int().min(500).max(20000).default(10000).describe("한 번에 읽을 글자 수"),
      }),
      annotations: READ_ONLY,
    },
    async ({ rcept_no, file, find, offset, max_chars }, ctx) => {
      try {
        const doc = await loadDocument(rcept_no, file, ctx.mcpReq.signal);
        const head = [`# 공시 원문 ${rcept_no} — 파일 ${doc.file} (전체 ${doc.text.length.toLocaleString()}자)`, `브라우저로 보기: ${viewer(rcept_no)}`];
        if (find) {
          const hits: string[] = [];
          let total = 0;
          for (const m of doc.text.matchAll(looseFinder(find))) {
            total++;
            if (hits.length < 12) {
              const i = m.index;
              hits.push(`- offset ${i}: …${doc.text.slice(Math.max(0, i - 150), i + m[0].length + 250).replace(/\n+/g, " ⏎ ")}…`);
            }
          }
          if (total === 0) return text(`${head.join("\n")}\n\n'${find}' 를 찾지 못했습니다. 다른 말(예: '영업수익', '자본총계', '손익계산서')로 찾거나 목차를 보세요.`);
          return text(`${head.join("\n")}\n\n'${find}' ${total}곳 중 ${hits.length}곳:\n${hits.join("\n")}\n\n읽으려면 해당 offset 으로 다시 호출하세요.`);
        }
        if (offset >= doc.text.length) return text(`${head.join("\n")}\n\noffset ${offset} 은 문서 끝(${doc.text.length}자)을 넘었습니다.`);
        const chunk = doc.text.slice(offset, offset + max_chars);
        const next = offset + chunk.length;
        const parts = [...head];
        if (offset === 0) {
          if (doc.files.length > 1) parts.push("", "ZIP 안의 파일:", ...doc.files.map((f) => `- ${f.name} (${Math.max(1, Math.round(f.size / 1024)).toLocaleString()} KB)${f.name === doc.file ? " ← 지금 읽는 파일" : ""}`));
          if (doc.outline.length) parts.push("", "목차(제목 — offset):", ...doc.outline.slice(0, 80).map((o) => `- ${o.title} — ${o.offset}`), ...(doc.outline.length > 80 ? [`- … 외 ${doc.outline.length - 80}개`] : []));
        }
        parts.push("", `--- 본문 ${offset}~${next} ---`, chunk, "", next < doc.text.length ? `이어 읽기: offset=${next}` : "(문서 끝)");
        return text(parts.join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 9 ── 연결 점검
  server.registerTool(
    "dart_check_connection",
    {
      title: "DART 커넥터 연결 점검",
      description: "커넥터가 제대로 설치됐는지 점검합니다: 서버 실행 지역, 인증키 입력 여부(값은 보여주지 않음), DART 서버 응답 여부와 속도. 다른 dart_ 도구가 오류를 낼 때 먼저 실행하세요.",
      inputSchema: z.strictObject({}),
      annotations: READ_ONLY,
    },
    async (_a, ctx) => {
      const started = Date.now();
      let dart: string;
      try {
        const r = await dartJson("company", { corp_code: "00126380" }, ctx.mcpReq.signal);
        dart = r.status === "000" ? `정상 (${Date.now() - started}ms, 시험 조회: ${String(r.raw.corp_name ?? "")})` : `응답은 왔으나 상태 ${r.status}: ${r.message}`;
      } catch (e) {
        dart = `실패 — ${e instanceof DartError ? e.message : "알 수 없는 오류"}`;
      }
      const i = info();
      return text(["# DART 커넥터 연결 점검", ...Object.entries(i).map(([k, v]) => `- ${k}: ${v}`), `- DART 서버 호출: ${dart}`].join("\n"));
    },
  );
}

/** 배포 후 자체 점검(2): 입력 검증 규칙과 항목표가 온전한지. 실패한 항목 이름을 돌려줍니다. */
export function selfTest(): string[] {
  const bad = selfTestDart();
  const check = (name: string, ok: boolean) => {
    if (!ok) bad.push(name);
  };
  check("corpCode", CorpCode.safeParse("00126380").success && !CorpCode.safeParse("1234567a").success);
  check("ymd", ymd("20250331") === "2025-03-31" && ymd("x") === "x");
  check("reportItems", ITEM_KEYS.length === 30 && ITEM_KEYS.every((k) => /^[A-Za-z0-9]+$/.test(REPORT_ITEMS[k][0]) && REPORT_ITEMS[k][2].split(",").every((p) => /^[a-z0-9_]+:.+$/.test(p))));
  check("reportCodes", Object.values(REPORT_CODES).join() === "11011,11012,11013,11014");
  return bad;
}
