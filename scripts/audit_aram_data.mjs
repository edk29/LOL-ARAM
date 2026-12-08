#!/usr/bin/env node
/**
 * Full-roster ARAM: Mayhem data & copy integrity auditor for HEXTECH ARSENAL (index.html).
 * Scans all 173 champions × all ARAM playstyles × all recommended augments & Stat Anvils.
 *
 * Usage: node scripts/audit_aram_data.mjs
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML_PATH = path.resolve(__dirname, '../index.html');

const GENERIC_COMMENT_PATTERNS = [
  /屬性契合，無核心推薦卡時表現不俗/,
  /泛用性高，缺乏核心卡時可穩定選用/
];
const ON_HIT_NAME_REGEX = /(鬼索|特效|殞落|智慧末刃|on-?hit)/i;
const CRIT_ITEM_REGEX = /(無盡|收集者|蒐集者|幻影之舞|火砲|火炮|綠雙|雲陶)/;
const CRIT_ANVIL_REGEX = /(暴擊率|暴擊傷害|暴傷)/;

// Load & execute the read-only data engine from index.html in an isolated shim
const html = fs.readFileSync(HTML_PATH, 'utf-8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
if (!scriptMatch) {
  console.error('❌ 無法在 index.html 中找到 <script> 區塊。');
  process.exit(1);
}

const code = scriptMatch[1].replace(/\/\/ 10\. INIT[\s\S]*$/, `
  globalThis.__AUDIT__ = {
    CHAMPIONS,
    AUGMENTS,
    ITEMS,
    ZH_TW,
    WOD_ITEM_REASONS,
    getBuildCoreAp,
    getWeaponOfDestinyItems,
    getChampionBuilds,
    getRecommendedAnvils,
    getChampAllPlaystyleAugments,
    buildChampionAugmentRationale,
    getItemName,
    getAugName,
    tr,
    setZh: () => { state.lang = 'zh-TW'; }
  };
})();
`);

const dummyEl = () => ({
  addEventListener: () => {},
  removeEventListener: () => {},
  classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
  setAttribute: () => {},
  getAttribute: () => null,
  style: {},
  querySelector: () => dummyEl(),
  querySelectorAll: () => [],
  innerHTML: '',
  textContent: '',
  value: ''
});

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.window = { location: { href: 'http://localhost/', search: '' }, addEventListener: () => {}, scrollTo: () => {} };
globalThis.document = {
  getElementById: () => dummyEl(),
  querySelector: () => dummyEl(),
  querySelectorAll: () => [],
  documentElement: { lang: 'zh-TW' },
  addEventListener: () => {},
  body: dummyEl()
};
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-TW' }, configurable: true });

new Function(code)();
const A = globalThis.__AUDIT__;
A.setZh();

const issues = [];
let totalBuilds = 0;
let totalAugs = 0;

for (const champ of A.CHAMPIONS) {
  const champName = champ.zhName || champ.name;
  const builds = A.getChampionBuilds(champ, 'aram', champ.lanes[0]);

  builds.forEach((build, bIdx) => {
    totalBuilds++;
    const buildName = A.tr(build.styleShort || build.label || `流派#${bIdx + 1}`);
    const coreIds = build.core || [];
    const coreText = coreIds.map((id) => A.getItemName(id)).join(' ');

    const hasRageblade = coreIds.includes('guinsoo') || /鬼索|rageblade/i.test(coreText);
    const hasCritCore = coreIds.some((id) => ['ie', 'collector', 'yuntal', 'navori', 'rfc', 'pd'].includes(id)) || CRIT_ITEM_REGEX.test(coreText);
    const isOnHitNamed = ON_HIT_NAME_REGEX.test(buildName);
    const isPureOnHit = hasRageblade || (isOnHitNamed && !hasCritCore);

    // 檢查 1：流派命名與核心裝矛盾 & 特效流誤推暴擊鐵砧
    if (hasRageblade && /暴擊/.test(buildName) && !hasCritCore) {
      issues.push({
        type: '流派命名與核心裝矛盾',
        target: `${champName} [${buildName}]`,
        detail: `核心裝含「鬼索」且無暴擊大裝，但流派名稱卻標為「${buildName}」`
      });
    }

    if (isPureOnHit) {
      const rec = A.getRecommendedAnvils(champ, build);
      const anvilNames = [...rec.prismatic, ...rec.gold, ...rec.silver].map((x) => x.zh || x.en || '').join(' ');
      if (CRIT_ANVIL_REGEX.test(anvilNames)) {
        issues.push({
          type: '特效流誤推暴擊鐵砧',
          target: `${champName} [${buildName}]`,
          detail: `偵測到純鬼索/特效流派，但屬性鐵砧推薦了「暴擊率 / 暴擊傷害」(${anvilNames})`
        });
      }
    }

    // 檢查 1B：命定武器（可選穿透裝或情境高成長裝，不強制等於核心首件）必須符合流派傷害屬性，且具備評語
    const wodPicks = A.getWeaponOfDestinyItems(champ, build);
    const wod1 = wodPicks[0];
    if (wod1 && A.ITEMS[wod1]) {
      const wodStats = (A.ITEMS[wod1].stats || []).join(' ');
      const coreStats = coreIds.map((id) => (A.ITEMS[id]?.stats || []).join(' ')).join(' ');
      const hasApCore = /Ability Power/i.test(coreStats);
      const hasAdCore = /Attack Damage/i.test(coreStats);
      const wodIsPureAp = /Ability Power/i.test(wodStats) && !/Attack Damage/i.test(wodStats);
      const wodIsPureAd = /Attack Damage/i.test(wodStats) && !/Ability Power/i.test(wodStats);
      if (wodIsPureAp && hasAdCore && !hasApCore) {
        issues.push({
          type: '首選命定武器與流派屬性衝突',
          target: `${champName} [${buildName}]`,
          detail: `純物理核心 [${coreText}] 卻首選魔攻命定武器「${A.getItemName(wod1)}」`
        });
      }
      if (wodIsPureAd && hasApCore && !hasAdCore) {
        issues.push({
          type: '首選命定武器與流派屬性衝突',
          target: `${champName} [${buildName}]`,
          detail: `純魔攻核心 [${coreText}] 卻首選物攻命定武器「${A.getItemName(wod1)}」`
        });
      }
      if (isPureOnHit && /Critical Strike/i.test(wodStats)) {
        issues.push({
          type: '首選命定武器與流派屬性衝突',
          target: `${champName} [${buildName}]`,
          detail: `純特效流 [${coreText}] 卻首選暴擊命定武器「${A.getItemName(wod1)}」`
        });
      }
      for (const wid of wodPicks) {
        if (!A.WOD_ITEM_REASONS[wid]) {
          issues.push({
            type: '命定武器缺少專屬評語',
            target: `${champName} [${buildName}]`,
            detail: `推薦的命定武器「${A.getItemName(wid)}」(${wid}) 未定義於 WOD_ITEM_REASONS`
          });
        }
      }
    }

    // 檢查 2：增幅裝置評語重複貼上 & 卡名語意錯置
    const augs = A.getChampAllPlaystyleAugments(champ, build);
    const commentMap = new Map();

    augs.forEach((item) => {
      totalAugs++;
      const augName = A.getAugName(item.id);
      const comment = (A.buildChampionAugmentRationale(item.id, champ, build, item.ev?.rawScore || 70, null) || '').trim();

      if (comment.length >= 8) {
        const isGeneric = GENERIC_COMMENT_PATTERNS.some((re) => re.test(comment));
        if (!isGeneric) {
          if (!commentMap.has(comment)) commentMap.set(comment, []);
          commentMap.get(comment).push(augName);
        }
      }

      if (augName.includes('超狙武器') && /攻速/.test(comment) && !/(距離|射程|手長)/.test(comment)) {
        issues.push({
          type: '增幅評語張冠李戴',
          target: `${champName} [${buildName}] - ${augName}`,
          detail: `加射程卡卻寫成攻速評語：「${comment}」`
        });
      }

      if (augName.includes('強化攻擊') && /(治療|護盾|團隊續戰)/.test(comment)) {
        issues.push({
          type: '增幅評語張冠李戴',
          target: `${champName} [${buildName}] - ${augName}`,
          detail: `普攻附傷卡卻誤貼治療護盾評語：「${comment}」`
        });
      }

      if (augName.includes('究極九頭蛇') && !/九頭蛇|步履破壞者|hydra/i.test(coreText)) {
        issues.push({
          type: '增幅與核心出裝衝突',
          target: `${champName} [${buildName}] - ${augName}`,
          detail: `推薦了「究極九頭蛇」，但該流派核心裝（${coreText}）不含任何九頭蛇系裝備`
        });
      }

      if (isPureOnHit && augName.includes('狂暴一擊')) {
        issues.push({
          type: '增幅與流派反向收益',
          target: `${champName} [${buildName}] - ${augName}`,
          detail: `鬼索/特效流推薦了「狂暴一擊」（扣除攻速轉暴傷會廢掉特效流核心）`
        });
      }

      const rawEnEff = (A.AUGMENTS[item.id]?.effect || '').toLowerCase();
      const isAllySupport = /heal and shield power|heal & shield power|shielding an ally|healing or shielding|used on an ally|blesses them|lowest health ally|allied champion|nearby allies/.test(rawEnEff);
      if (!isAllySupport && /團隊治療與護盾|保排與續戰/.test(comment)) {
        issues.push({
          type: '傷害卡套用到保護模板',
          target: `${champName} [${buildName}] - ${augName}`,
          detail: `非團隊保護卡卻套用了保護評語：「${comment}」`
        });
      }

      if ((item.id === 'eureka' || item.id === 'aram_bigbrain') && A.getBuildCoreAp(build) < 120 && !coreIds.includes('rabadons')) {
        issues.push({
          type: '低魔攻流派誤推高魔攻轉換卡',
          target: `${champName} [${buildName}] - ${augName}`,
          detail: `核心裝魔攻僅 ${A.getBuildCoreAp(build)} AP，卻推薦了「${augName}」`
        });
      }
    });

    for (const [comment, names] of commentMap.entries()) {
      const uniqueNames = [...new Set(names)];
      if (uniqueNames.length > 1) {
        issues.push({
          type: '增幅評語重複貼上',
          target: `${champName} [${buildName}]`,
          detail: `[${uniqueNames.join('、')}] 共用了完全相同的評語：「${comment}」`
        });
      }
    }
  });
}

// 檢查 3：命定武器（WOD_ITEM_REASONS）屬性文案與裝備實際數值一致
for (const [itemId, copy] of Object.entries(A.WOD_ITEM_REASONS || {})) {
  const item = A.ITEMS[itemId];
  if (!item) continue;
  const statsText = (item.stats || []).join(' ');
  const hasHealth = /\bHealth\b/i.test(statsText);
  if (!hasHealth && (/(^|[、，＋+\s\d])生命(?!偷取)/.test(copy.zh || '') || /(?<!Max-)\bHP\b/i.test(copy.en || ''))) {
    issues.push({
      type: '命定武器屬性與評語不符',
      target: `WOD_ITEM_REASONS.${itemId} (${A.getItemName(itemId)})`,
      detail: `裝備無生命數值 (${statsText})，但評語提及生命：「${copy.zh}」`
    });
  }
}

// 檢查 4：ZH_TW.augments 翻譯缺字／漏數值檢查
for (const [augId, entry] of Object.entries(A.ZH_TW?.augments || {})) {
  const eff = entry?.effect || '';
  if (/衰減至。|替換為。/.test(eff)) {
    issues.push({
      type: '增幅描述缺字或漏數值',
      target: `ZH_TW.augments.${augId} (${entry?.name || augId})`,
      detail: `描述出現疑似漏字：「${eff}」`
    });
  }
}

console.log(`📊 掃描範圍：${A.CHAMPIONS.length} 位英雄 / ${totalBuilds} 套大混戰流派 / ${totalAugs} 張推薦增幅`);

if (issues.length === 0) {
  console.log('✅ 掃描完成！未發現任何特效流誤標暴擊、增幅語意錯置或評語重複問題。');
} else {
  console.log(`🔍 掃描完成，共發現 ${issues.length} 筆異常條目：\n`);
  const grouped = issues.reduce((acc, item) => {
    (acc[item.type] ||= []).push(item);
    return acc;
  }, {});
  for (const [type, list] of Object.entries(grouped)) {
    console.log(`【${type}】(${list.length} 筆)`);
    list.forEach((x) => console.log(`  - ${x.target}: ${x.detail}`));
    console.log('');
  }
  process.exit(1);
}
