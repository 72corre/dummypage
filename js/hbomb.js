import { ME_SLOT_KEYS } from './counter.js';

// Hボムプランナーの計算エンジン（2026-11-19 実装フライト）。
// 場の状態（各敵のボム）と手の並びだけを入力にし、表示される数値は
// すべてここから再生計算する。ダメージ式は公式の要素で組み、
// 素材ボム数の効きだけ Wiki 由来の式を使う（検証ケース:
// Lv70・素材16・倍率50・同時補正1.2・敵防御9999・補正なし
// → 225,001。外部の計算ツールと一致）。
//
// 公式（バトルヘルプ「ハイドロボム」、正本）:
// - 速は対象と左右に最も近い敵、重は対象のみ、錬は敵全体
//   （対象以外は威力減少=ダメージ補正に0.5倍）。
// - 同じ能力のボムは同じ対象に同時に1個まで。1体に3個まで。
//   それ以外の使用回数の制限はない（奥義・覚醒スキルも、別対象や
//   錬成で消費された後の再使用は可。1回のみなのは秘奥義だけ）。
// - 錬成: 対象のボムを全て解除し、解除した倍率の合計+錬成能力の
//   倍率の錬を付ける（上限50倍）。導火線はリセットされる。
//   対象に何が付いているかで錬成の可否は変わらない（速だけでも、
//   何も付いていなくても錬成できる。公式どおり）。
// - 状態分岐の行動（branchOnHeavy、ウァプラR奥義の専用霊宝版）:
//   原文「対象の状態に応じてさらに効果が発生」どおり、対象ごとに
//   分岐する。重が付与されていなければ重を付与し、重が付与されて
//   いれば錬成する（両方を同時には行わない。2026-11-20
//   ユーザー確定）。錬が付いていても重が無ければ付与の側になる。
//   錬成で重が消費された後は、対象に自分の錬だけが残っていても
//   次の使用で重を付け直せる（付け直した重は錬と併存し、さらに
//   次の使用で両方を素材に錬成できる。2026-11-20 ユーザー指摘で
//   修正: 「同じ能力は同時に1個まで」の数えは、その能力が付与
//   する種類のボムだけを対象にし、錬成でできた錬は数えない。
//   錬成だけの行動に再使用の制限が無いこととも揃う）。
// - ダメージ上昇状態はボム単位。上昇状態のボムを錬成すると、
//   できた錬も上昇状態になる。
// ダメージ上昇の演算（2026-11-19 ユーザー決定で確定）:
//   上昇値 = 状態系の値（ボムの boost。錬成では素材の最大値を継承）
//          + 付与者（錬では錬成者）の装備分（ボムの equipBoost）。
//   装備分はそのキャラの装備合計（該当霊宝を複数付けていれば
//   その合計、同じ霊宝の重複も個数分）で、ボム1個につき1度
//   だけ適用され、継承されない
//   （錬成のたびに錬成者本人の装備で付け直す。例: 専用霊宝つき
//   ヒュトギン奥義の強化+70%に修羅の仮面+3%で合計73%。仮面持ち
//   が何回錬成しても73%のまま）。
//   装備分は霊宝（修羅の仮面+3%・慈愛と安寧の香炉+4%、索引の
//   reishouBoost）とオーブ特性（氷龍帝オロチの重+20%、selfBoost
//   として乗り錬成で失われる）の2系統。
// Wiki 由来の式（特殊状態ページ）:
// - 速・重: ((100+付与者Lv×15)×倍率-敵防御力)×同時爆破補正×ダメージ補正
// - 錬: ((100+付与者Lv×15+錬成補正)×倍率-敵防御力)×同時爆破補正
//   ×ダメージ補正、錬成補正=(解除した速・重の総数+錬成回数)
//   ×付与者Lv×2.5（材料の合計は30で上限）
// - 同時爆破補正 = 1+0.1×同時に爆発するボムの総数（1個なら1）
// 弱体（2026-11-19 追加フライト）:
// - 編成が自分で付ける防御力低下と虚弱を、強化の手と同じ扱いで
//   起爆計算に入れる。外付けの前提トグルは作らない。
// - 防御力低下は敵ごとに発生源（能力）単位で持ち、異なる発生源は
//   加算、同じ発生源は上書き（_common-rules.json「デバフの重ね
//   がけ」）。実効防御力は防御×(1-合計)で小数点以下切り捨て、
//   0未満にはならない。
// - 虚弱は特殊状態。付いている敵に弱体・状態異常の種類が付いて
//   いるほど被ダメージが上がる（corpus-status/虚弱.json）。上昇
//   率は1種につき30%（Wiki バラム page の専用霊宝解説。12種・
//   360%まで確認、上限は不明）。分類は「与ダメージ増加補正」の
//   枠で、同枠とは加算（corpus-status/ダメージ計算.json）。
//   そのため起爆ダメージのダメージ補正へ、ボムの上昇分と加算で
//   入れる（錬の波及では枠ごと0.5倍）。
// - 弱体は時計が無いので、構成に含まれる弱体は全て有効として
//   扱う（旧ターン数モードは 2026-11-28 の作り替えで廃止）。
// - 弱体の1回ルール（ユーザー決定）: 独立した弱体付与の行動
//   （ボム行動に付随しないもの）は、対象の敵にその種類が既に
//   付いていれば付け直せない（checkAction が「弱体済み」を返す。
//   手動パレットのグレーアウトと、おまかせ探索の分岐削減は
//   この同じ判定で揃える）。種類が違えば別々に付けられる。
//   持続が切れれば再び付けられる。ボム行動に付随する弱体
//   （秘奥義の防御力低下など）は行動の一部として対象外。
// - 付着の状態（2026-11-20）: 敵の debuffs が「付いている弱体・
//   状態異常の集合」そのもので、1件ごとに発生源（誰の・どの
//   行動か）を刻む。逐次条件（前段が条件の状態を付ける行動の
//   後段）は生成時に索引へ含めてあるため、エンジンは付着を
//   そのまま集合として数える（虚弱の種類数は集合の種類数）。
//   付着は removeDebuff で1件ずつ取り除ける。
// - 種類だけの行動（攻撃力低下・状態異常など、防御力低下でも
//   虚弱でもないもの）は、虚弱の数えにしか効かないため、編成に
//   虚弱の手が無い場合はおまかせ・パレットの候補から外す。
// Lv段階（2026-11-20）: 索引の levels を持つ行動は、現在のLvで
// 解決した形で判定・適用する。Lvの上がり方は levelMode で、
// 'use' は発生源ごとの使用回数（場の useCounts）、'turn' は
// 適用ターンの番号（アガリアレプトの覚醒スキルだけ。コーパスの
// 注記「ターン経過でLv上昇」）。時計は無いため、'turn' 型は
// 到達しうる最大Lvで解決する（構成は例示のため）。
// 重複付与（stacks、サルガタナスのスキル専用霊宝版）: 原文
// 「この効果は重複して付与される」に従い、同じ発生源でも
// 上書きせず付け足す（弱体済みの1回ルールも適用しない）。
// 特性の手（free、シャミハザRの特性ボム）: 誰かのアタックに
// 付随する発生のため、重さは0として数える。

export const PLACER_LEVEL = 70; // 付与者Lvは星6・Lv70を基準にする
export const MAX_BOMBS_PER_ENEMY = 3;
export const REN_MULT_CAP = 50;
export const REN_COUNT_CAP = 30;

const KIND_LABEL = { fast: '速', heavy: '重', ren: '錬' };
export const bombKindLabel = (kind) => KIND_LABEL[kind] || kind;

// 敵の陣形の決まり（2026-11-19 ユーザー訂正で確定）:
// - 左右の位置は編成データのスロット順（party 配列の位置）。
//   空きマス（null）は位置だけが残り、敵はいない。
// - 前列／後列はクラスで決まる（ファイター・トルーパーは前列、
//   スナイパーは後列）。クラス不明の敵は前列として扱う（データに
//   無い敵の列を捏造しないための便宜上の置き方）。
// - 「横一列」の行動は、対象と同じ列（前列なら前列の全員、後列
//   なら後列の全員）に届く。列に3体いれば3体、1体なら1体。
// - 速の巻き込みは列と無関係に、スロット順で左右に最も近い敵に
//   届く（空きマスは飛ばす）。
export function rowOfEnemy(e) {
  if (e && (e.row === 'front' || e.row === 'back')) return e.row;
  return e && e.cls === 'スナイパー' ? 'back' : 'front';
}

export function formationLayout(enemies) {
  const slots = enemies.map((e, i) => (e && typeof e.slot === 'number' ? e.slot : i));
  const rowOf = enemies.map((e) => rowOfEnemy(e));
  const back = [];
  const front = [];
  enemies.forEach((_, i) => (rowOf[i] === 'back' ? back : front).push(i));
  const bySlot = (a, b) => slots[a] - slots[b];
  back.sort(bySlot);
  front.sort(bySlot);
  const rows = [back, front].filter((r) => r.length);
  return { rows, slots, rowOf };
}

// 編成メンバー1人分のボム行動（メギドの能力+装備オーブ）。
// member: { id, orbId, specialReishou, reishouIds }
// 専用霊宝のバリエーションがある能力は、装備時にそちらへ差し替える。
// 装備まわりの上昇はどちらも「装備者本人のボムにだけ乗る」:
// - heavyBoost: オーブの特性（氷龍帝オロチの重+20%）。本人が置く
//   重全てに乗り、ボムの selfBoost として持つ。錬成では落ちる。
// - bombBoost: 霊宝の特性（修羅の仮面+3%・慈愛と安寧の香炉+4%）。
//   そのキャラの装備合計（同じ霊宝の重複も個数分を合計）を、
//   ボムの equipBoost として持つ。装備分はボム1個につき1度だけ
//   付き、他キャラの分とは合算されない。錬では素材の分は引き
//   継がず、錬成者本人の装備合計だけが付き直す。
export function memberActions(data, member) {
  const out = [];
  const orb = member.orbId && data && data.orbs ? data.orbs[member.orbId] : null;
  const heavyBoost = orb ? (orb.traitHeavyBoost || 0) : 0;
  const table = (data && data.reishouBoost) || {};
  const bombBoost = (member.reishouIds || [])
    .reduce((sum, id) => sum + (table[id] || 0), 0);
  const rec = data && data.megido ? data.megido[member.id] : null;
  if (rec) {
    const byKey = new Map();
    for (const a of rec.actions) {
      if (a.needsReishou) {
        if (member.specialReishou) byKey.set(a.key, a);
      } else if (!byKey.has(a.key)) byKey.set(a.key, a);
    }
    for (const a of byKey.values()) out.push({ member, action: a, heavyBoost, bombBoost });
  }
  if (orb) {
    for (const a of orb.actions) {
      out.push({ member, action: a, heavyBoost, bombBoost, orbCt: orb.ct });
    }
  }
  return out;
}

// 編成にHボム技（付与・錬成・強化）を持つメンバーがいるか。
// フォトン追加だけのオーブでは道具を出さない。弱体だけの手でも
// 出さない（表示条件はHボム技の有無。2026-11-19 ユーザー決定）。
export function formationHasBombActions(data, members) {
  return members.some((m) => memberActions(data, m)
    .some((c) => c.action.place || c.action.ren || c.action.enhance));
}

// 編成に虚弱の手があるか（種類だけの行動を候補に入れる条件）。
export function formationHasWeakAction(data, members) {
  return members.some((m) => memberActions(data, m)
    .some((c) => c.action.debuff && c.action.debuff.weak));
}

// その行動が付ける弱体の種類（防御力低下・虚弱・その他の種類）。
export function debuffTypesOf(action) {
  const d = action && action.debuff;
  if (!d) return [];
  const out = [];
  if (d.defDown) out.push('防御力低下');
  if (d.weak) out.push('虚弱');
  for (const t of d.types || []) out.push(t.type);
  return out;
}

// ボム行動に付随しない、弱体だけの行動か（1回ルールの対象）。
export function isDebuffOnlyAction(action) {
  return Boolean(action && action.debuff && !action.place && !action.ren
    && !action.enhance && !action.steal && !action.grantsPhoton
    && !action.setsAwakened);
}

// 防御力低下でも虚弱でもない、種類だけの行動か（虚弱の数え専用）。
export function isTypesOnlyAction(action) {
  return Boolean(action && action.debuff && !action.debuff.defDown
    && !action.debuff.weak && !action.place && !action.ren
    && !action.enhance && !action.steal && !action.grantsPhoton
    && !action.setsAwakened);
}

// 全てのLvで種類だけの行動か（候補の絞り込み用。後のLvで
// 防御力低下や虚弱が付く行動は、種類だけとはみなさない）。
export function isTypesOnlyOverall(action) {
  if (!action) return false;
  return actionSnapshots(action).every((s) => isTypesOnlyAction({
    ...action,
    place: s ? s.place : undefined,
    ren: s ? s.ren : undefined,
    enhance: s ? s.enhance : undefined,
    debuff: s ? s.debuff : undefined,
  }));
}

export function actionKeyOf(ctx) {
  return ctx.action.medium === 'オーブ'
    ? `orb:${ctx.member.orbId}` : `${ctx.member.id}:${ctx.action.key}`;
}

// 戦闘不能時に蘇生する敵の、倒し切るのに要る実効HP: 本体のHPに、
// 蘇生のたびに戻る分（最大HP×hpPct）を回数ぶん足したもの。
// 蘇生が無ければ通常のHPそのもの。revive は VM が特性文から導く
// { times, hpPct, shift }。
// シフト後のHP依存の軽減（shift.reductionMax。直線で確定:
// 軽減率 = 最大値 × 現在HP/最大HP、2026-11-21 ユーザー裁定）が
// ある敵は、蘇生分の区間を軽減込みで数える。区間のHP x における
// 軽減率は reductionMax × x/最大HP なので、区間を削り切るのに
// 要るダメージは ∫dx/(1 - reductionMax×x/最大HP) を 0..蘇生分 で
// 積分した (最大HP/reductionMax) × -ln(1 - reductionMax×蘇生分/最大HP)。
// シフトは最初の蘇生で起き、以降の蘇生もシフト後の形で戻るため、
// 軽減は全ての蘇生分に掛かる。同時爆破の判定はこの実効HPとの
// 比較で一貫させる（爆発の中で形が移る過程も、この閾値に畳む）。
export function effectiveHpOf(e) {
  if (!e || typeof e.hp !== 'number') return e ? e.hp : null;
  const r = e.revive;
  if (!r) return e.hp;
  const portion = Math.floor(e.hp * r.hpPct / 100);
  const red = r.shift && r.shift.reductionMax > 0 ? r.shift.reductionMax : 0;
  if (!red) return e.hp + r.times * portion;
  const term = Math.min(red * portion / e.hp, 1 - 1e-9);
  const reducedPortion = Math.floor((e.hp / red) * -Math.log(1 - term));
  return e.hp + r.times * reducedPortion;
}

export function emptyField(enemies) {
  return {
    enemies: enemies.map((e, i) => ({
      name: e.name, hp: e.hp, def: e.def, bombs: [], debuffs: [],
      slot: typeof e.slot === 'number' ? e.slot : i,
      cls: e.cls || null,
      row: e.row || null,
      revive: e.revive || null,
    })),
    secretUsed: false,
    useCounts: {},
  };
}

function cloneField(field) {
  return {
    enemies: field.enemies.map((e) => ({
      ...e,
      bombs: e.bombs.map((b) => ({ ...b })),
      debuffs: (e.debuffs || []).map((d) => ({ ...d })),
    })),
    secretUsed: field.secretUsed,
    useCounts: { ...(field.useCounts || {}) },
  };
}

// 発生源キー（付着の発生源と使用回数の数えで共用）。
export function sourceKeyOf(ctx) {
  return `${actionKeyOf(ctx)}|${ctx.member.id}`;
}

// 行動の Lv ごとのスナップショット（levels が無ければ行動自身）。
export function actionSnapshots(action) {
  return action && Array.isArray(action.levels) && action.levels.length
    ? action.levels : [action];
}

// どのLvでもよいので、ボム・錬成・強化・弱体のどれかを持つか
// （候補の絞り込みの物差し。Lv1では効果が無く後のLvで付く
// 行動＝アイムのスキル等を候補から落とさないため）。
export function actionHasEffectAtAnyLevel(action) {
  return actionSnapshots(action)
    .some((s) => s && (s.place || s.ren || s.enhance || s.debuff));
}

// 現在のLvで解決した行動を返す（levels が無ければ行動自身）。
// 戻り値には解決した Lv（snap.lv）を level として持つ。
export function effectiveAction(field, ctx, turn = 0) {
  const a = ctx.action;
  if (!a || !Array.isArray(a.levels) || !a.levels.length) return a;
  let idx;
  if (a.levelMode === 'turn') {
    idx = (typeof turn === 'number' && turn >= 1)
      ? Math.min(turn, a.levels.length) - 1
      : a.levels.length - 1;
  } else {
    const used = (field && field.useCounts && field.useCounts[sourceKeyOf(ctx)]) || 0;
    idx = Math.min(used, a.levels.length - 1);
  }
  const snap = a.levels[idx];
  const out = { ...a };
  delete out.place;
  delete out.ren;
  delete out.enhance;
  delete out.debuff;
  if (snap.place) out.place = snap.place;
  if (snap.ren) out.ren = snap.ren;
  if (snap.enhance) out.enhance = snap.enhance;
  if (snap.debuff) out.debuff = snap.debuff;
  if (snap.range) out.range = snap.range;
  out.level = snap.lv;
  return out;
}

// ---- 弱体の状態 ----
// 敵の debuffs: [{ key, type, pct, appliedTurn, turns, byName,
//   medium, actionName }]
// key は発生源（能力×使用者）。同じ発生源の同じ種類は上書き、
// 異なる発生源は共存する（防御力低下は合計が効く）。byName・
// medium・actionName は発生源の表示用（ポップアップの一覧）。
// appliedTurn / turns は索引由来の記録として保持するだけで、
// 時計は無いため有効範囲の判定には使わない（置いた弱体は
// 全部効いているものとして数える）。
export function activeDebuffs(enemy) {
  return enemy.debuffs || [];
}

export function defDownTotal(enemy) {
  return activeDebuffs(enemy)
    .filter((d) => d.type === '防御力低下')
    .reduce((s, d) => s + (d.pct || 0), 0);
}

export function effectiveDef(enemy) {
  if (typeof enemy.def !== 'number') return enemy.def;
  const total = defDownTotal(enemy);
  if (!total) return enemy.def;
  return Math.max(0, Math.floor(enemy.def * (1 - total)));
}

// 虚弱の上昇率（1種あたり）。根拠は Wiki バラム page の専用霊宝
// 解説（12種・360%まで確認、上限不明）。
export const WEAK_PER_TYPE = 0.3;

// 虚弱が付いている敵に付いている、弱体・状態異常の種類数
// （虚弱自身は数えない）。虚弱が無ければ 0。
export function weakTypeCount(enemy) {
  const act = activeDebuffs(enemy);
  if (!act.some((d) => d.type === '虚弱')) return 0;
  return new Set(act.filter((d) => d.type !== '虚弱').map((d) => d.type)).size;
}

export function weakBonusOf(enemy) {
  return WEAK_PER_TYPE * weakTypeCount(enemy);
}

function debuffOn(field, ctx, targetIdx, turn) {
  const d = ctx.action.debuff;
  if (!d) return;
  const src = sourceKeyOf(ctx);
  for (const i of targetsOf(field, ctx.action, targetIdx)) {
    const e = field.enemies[i];
    // 重複付与（stacks）: 同じ発生源でも上書きせず、回数分の
    // サフィックスを付けた別キーで付け足す（防御力低下は
    // 付着の合計が効くため、付けた分だけ重なる）。
    let key = src;
    if (ctx.action.stacks) {
      let maxN = -1;
      for (const x of e.debuffs || []) {
        if (x.key === src) maxN = Math.max(maxN, 0);
        else if (x.key.startsWith(`${src}#`)) {
          const v = Number(x.key.slice(src.length + 1));
          if (Number.isFinite(v)) maxN = Math.max(maxN, v);
        }
      }
      key = `${src}#${maxN + 1}`;
    }
    const put = (type, pct, turns) => {
      e.debuffs = (e.debuffs || []).filter((x) => !(x.key === key && x.type === type));
      e.debuffs.push({
        key, type, pct: pct || 0, appliedTurn: turn || 0, turns,
        byName: ctx.member.name, medium: ctx.action.medium,
        actionName: ctx.action.name,
      });
    };
    if (d.defDown) put('防御力低下', d.defDown.pct, d.defDown.turns);
    if (d.weak) put('虚弱', 0, d.weak.turns);
    for (const t of d.types || []) put(t.type, t.pct || 0, t.turns);
  }
}

export function targetsOf(field, action, targetIdx) {
  if (action.range === 'all') return field.enemies.map((_, i) => i);
  if (action.range === 'row') {
    // 横一列: 対象と同じ列（前列／後列）の全員。
    const { rowOf } = formationLayout(field.enemies);
    return field.enemies.map((_, i) => i).filter((i) => rowOf[i] === rowOf[targetIdx]);
  }
  return [targetIdx];
}

// 「同じ能力のボムは同じ対象に同時に1個まで」の判定。数えるのは
// その能力が付与する種類のボムだけにする: 錬成でできた錬は素材を
// 消費した結果であって、その能力が「付与したボム」ではない。
// 同じ能力のキーを持つ錬が残っていても付け直しは妨げない
// （状態分岐の行動が自分の錬成の後に重を付け直す場合）。
export function hasOwnPlacedBomb(enemy, ctx) {
  const places = Array.isArray(ctx.action.place) ? ctx.action.place : [ctx.action.place];
  const kinds = new Set(places.filter(Boolean).map((p) => p.kind));
  const key = actionKeyOf(ctx);
  return (enemy.bombs || []).some((b) => b.key === key && kinds.has(b.kind));
}

function placeOn(field, ctx, enemyIdx, turn) {
  const enemy = field.enemies[enemyIdx];
  const places = Array.isArray(ctx.action.place) ? ctx.action.place : [ctx.action.place];
  if (hasOwnPlacedBomb(enemy, ctx)) return false;
  for (const p of places) {
    if (!p) continue;
    if (enemy.bombs.length >= MAX_BOMBS_PER_ENEMY) return false;
    enemy.bombs.push({
      key: actionKeyOf(ctx),
      kind: p.kind,
      mult: p.mult,
      lv: PLACER_LEVEL,
      count: 0,
      boost: 0,
      selfBoost: p.kind === 'heavy' ? (ctx.heavyBoost || 0) : 0,
      equipBoost: ctx.bombBoost || 0,
      fuse: p.fuse,
      placedTurn: turn || 0,
      byName: ctx.member.name,
      medium: ctx.action.medium,
      actionName: ctx.action.name,
    });
  }
  return true;
}

function renOn(field, ctx, enemyIdx, turn) {
  const enemy = field.enemies[enemyIdx];
  const consumed = enemy.bombs;
  const multSum = consumed.reduce((s, b) => s + b.mult, 0);
  const prevRen = consumed.find((b) => b.kind === 'ren');
  const fastHeavyCount = consumed.filter((b) => b.kind !== 'ren').length;
  const boost = consumed.reduce((mx, b) => Math.max(mx, b.boost || 0), 0);
  enemy.bombs = [{
    key: actionKeyOf(ctx),
    kind: 'ren',
    mult: Math.min(REN_MULT_CAP, ctx.action.ren.base + multSum),
    lv: PLACER_LEVEL,
    count: (prevRen ? prevRen.count : 0) + fastHeavyCount + 1,
    boost,
    // 付与者本人の上昇（オロチ特性の selfBoost）は錬成で失われる。
    // 霊宝の上昇も素材からは引き継がず、錬成者本人の装備分だけ。
    selfBoost: 0,
    equipBoost: ctx.bombBoost || 0,
    fuse: ctx.action.ren.fuse,
    placedTurn: turn || 0,
    byName: ctx.member.name,
    medium: ctx.action.medium,
    actionName: ctx.action.name,
  }];
}

function enhanceOn(field, ctx, targetIdx) {
  const { pct, scope } = ctx.action.enhance;
  const idxs = scope === 'all' ? field.enemies.map((_, i) => i) : [targetIdx];
  for (const i of idxs) {
    for (const b of field.enemies[i].bombs) b.boost = Math.max(b.boost || 0, pct);
  }
}

// 対象に重が付与されているか（状態分岐の条件）。
export function hasHeavyBomb(enemy) {
  return Boolean(enemy && (enemy.bombs || []).some((b) => b.kind === 'heavy'));
}

// 行動の可否と理由（選択肢の使用中表示に使う）。
// ctx: { member, action }, opts: { secretUsed }
export function checkAction(field, ctx, targetIdx, opts = {}) {
  // Lv段階のある行動は、現在のLvで解決した形で判定する。
  const effCtx = {
    ...ctx,
    action: effectiveAction(field, ctx, 0),
  };
  const a = effCtx.action;
  if (a.secret && (opts.secretUsed || field.secretUsed)) {
    return { ok: false, reason: '秘奥義は1回のみ' };
  }
  const targets = targetsOf(field, a, targetIdx);
  // 弱体の1回ルール: 独立した弱体付与の行動（ボム行動に付随
  // しないもの）は、付ける種類の全てが対象の敵に既に付いて
  // いる間は付け直せない。種類が1つでも新しく付く対象がいれば
  // 使える。時計は無いため、付け直しは付着を取り除いた後に
  // なる。重複付与（stacks）の行動はこのルールの対象外
  // （付け足せる）。
  if (isDebuffOnlyAction(a) && !a.stacks) {
    const want = debuffTypesOf(a);
    const gains = targets.some((i) => want.some(
      (t) => !activeDebuffs(field.enemies[i]).some((d) => d.type === t)));
    if (!gains) return { ok: false, reason: '弱体済み' };
  }
  if (a.place && a.branchOnHeavy && a.ren) {
    // 状態分岐: 重がある対象は錬成になるため常に使える。重が無い
    // 対象は付与の可否（同じ能力が付与した重が既にある・3個まで）
    // で決まる。自分の錬成でできた錬だけが残る対象は、重が無い
    // ため付け直せる（錬は「使用中」の数えに入らない）。
    // 対象のどれか1つでも受けられれば使える。
    let anyRoom = false;
    let usedReason = null;
    for (const i of targets) {
      const e = field.enemies[i];
      if (hasHeavyBomb(e)) { anyRoom = true; continue; }
      if (hasOwnPlacedBomb(e, effCtx)) { usedReason = '使用中'; continue; }
      if (e.bombs.length >= MAX_BOMBS_PER_ENEMY) { usedReason = usedReason || 'ボムは3つまで'; continue; }
      anyRoom = true;
    }
    if (!anyRoom) return { ok: false, reason: usedReason || 'ボムは3つまで' };
  } else if (a.place) {
    let anyRoom = false;
    let usedReason = null;
    for (const i of targets) {
      const e = field.enemies[i];
      if (hasOwnPlacedBomb(e, effCtx)) { usedReason = '使用中'; continue; }
      if (e.bombs.length >= MAX_BOMBS_PER_ENEMY) { usedReason = usedReason || 'ボムは3つまで'; continue; }
      anyRoom = true;
    }
    if (!anyRoom) return { ok: false, reason: usedReason || 'ボムは3つまで' };
  }
  // 錬成は対象に何が付いているかで可否が変わらない（速だけでも、
  // 何も付いていなくても錬成できる。公式どおり）。そのため錬成の
  // 行動には付着物の有無による検査を置かない。
  if (a.enhance && !a.place && !a.ren) {
    const anyBombs = field.enemies.some((e) => e.bombs.length > 0);
    if (!anyBombs) return { ok: false, reason: 'ボムがありません' };
  }
  if (a.steal) {
    const anyBombs = targets.some((i) => field.enemies[i].bombs.length > 0);
    if (!anyBombs) return { ok: false, reason: 'ボムがある敵に使う' };
  }
  return { ok: true, reason: null };
}

// 場へ行動を適用する。適用できなければ null。
export function applyAction(field, ctx, targetIdx, turn = 0) {
  const check = checkAction(field, ctx, targetIdx);
  if (!check.ok) return null;
  const next = cloneField(field);
  // Lv段階のある行動は、現在のLvで解決した形を適用する。
  const effCtx = { ...ctx, action: effectiveAction(field, ctx, turn) };
  const a = effCtx.action;
  const targets = targetsOf(next, a, targetIdx);
  if (a.place && a.branchOnHeavy && a.ren) {
    // 状態分岐: 対象ごとに、重が付与されていれば錬成、無ければ
    // 重の付与。どちらも起きなければ手は不発（null）。
    let acted = false;
    for (const i of targets) {
      if (hasHeavyBomb(next.enemies[i])) {
        renOn(next, effCtx, i, turn);
        acted = true;
      } else if (placeOn(next, effCtx, i, turn)) {
        acted = true;
      }
    }
    if (!acted) return null;
  } else {
    if (a.place) {
      let placed = false;
      for (const i of targets) {
        if (placeOn(next, effCtx, i, turn)) placed = true;
      }
      if (!placed) return null;
    }
    if (a.ren) {
      for (const i of targets) {
        // 錬成は対象のボムを全て材料にする。ボムが無い対象にも
        // 錬成できる（錬成能力自体の倍率だけで錬ができる。公式どおり）。
        renOn(next, effCtx, i, turn);
      }
    }
  }
  if (a.enhance) enhanceOn(next, effCtx, targetIdx);
  if (a.debuff) debuffOn(next, effCtx, targetIdx, turn);
  if (a.secret) next.secretUsed = true;
  // 使用回数で上がるLvは、適用できた使用を1回として数える。
  if (ctx.action.levels && ctx.action.levelMode !== 'turn') {
    const k = sourceKeyOf(ctx);
    next.useCounts[k] = (next.useCounts[k] || 0) + 1;
  }
  return next;
}

export function removeBomb(field, enemyIdx, bombIdx) {
  const next = cloneField(field);
  const e = next.enemies[enemyIdx];
  if (!e || !e.bombs[bombIdx]) return field;
  e.bombs.splice(bombIdx, 1);
  return next;
}

// 付着（弱体・状態異常）を1件取り除く。取り除いた結果は
// 起爆プレビュー・弱体済みの判定・虚弱の種類数の全てに
// 反映される。該当が無ければ場をそのまま返す。
export function removeDebuff(field, enemyIdx, debuffIdx) {
  const next = cloneField(field);
  const e = next.enemies[enemyIdx];
  if (!e || !(e.debuffs || [])[debuffIdx]) return field;
  e.debuffs.splice(debuffIdx, 1);
  return next;
}

// 「このまま全部爆発したら」のライブ計算。全ボムが同時に爆発し、
// 誘爆で連鎖する前提。同時爆破補正は場のボム総数で決まる。
// 弱体は時計が無いため、構成にあるものを全て有効として扱う。
// 敵の防御力は防御力低下を差し引いた実効値。虚弱が付いている
// 敵には、弱体・状態異常の種類数×30%がダメージ補正の枠に
// 加算される（錬の波及では枠ごと0.5倍）。
// bombDamages はボム1個ごとの起爆ダメージ合計（対象への波及
// 込み）で、強化の手の効きの内訳に使う。
export function previewDetonation(field) {
  const simulCount = field.enemies.reduce((s, e) => s + e.bombs.length, 0);
  const factor = simulCount <= 1 ? 1 : 1 + 0.1 * simulCount;
  const per = field.enemies.map(() => ({ own: 0, ring: 0, splash: 0, total: 0 }));
  const bombDamage = new Map();
  const dmg = (bomb, targetIdx, boostPart, frameScale) => {
    const te = field.enemies[targetIdx];
    const def = effectiveDef(te);
    const defVal = typeof def === 'number' ? def : 0;
    const corr = (boostPart + weakBonusOf(te)) * frameScale;
    const renCorr = bomb.kind === 'ren'
      ? Math.min(bomb.count || 0, REN_COUNT_CAP) * bomb.lv * 2.5 : 0;
    const base = 100 + bomb.lv * 15 + renCorr;
    return Math.max(0, Math.floor((base * bomb.mult - defVal) * factor * corr));
  };
  const { slots } = formationLayout(field.enemies);
  field.enemies.forEach((e, i) => {
    for (const b of e.bombs) {
      const boostMul = 1 + (b.boost || 0) + (b.selfBoost || 0) + (b.equipBoost || 0);
      let dealt = 0;
      if (b.kind === 'fast') {
        // 速の巻き込みは列と無関係に、スロット順で左右に最も近い
        // 敵に届く（空きマスは飛ばす）。誘爆の連鎖も同じ届き方。
        let left = -1;
        let right = -1;
        field.enemies.forEach((_, t) => {
          if (t === i) return;
          if (slots[t] < slots[i] && (left < 0 || slots[t] > slots[left])) left = t;
          if (slots[t] > slots[i] && (right < 0 || slots[t] < slots[right])) right = t;
        });
        for (const t of [left, i, right]) {
          if (t < 0) continue;
          const d = dmg(b, t, boostMul, 1);
          dealt += d;
          if (t === i) per[t].own += d; else per[t].ring += d;
        }
      } else if (b.kind === 'heavy') {
        const d = dmg(b, i, boostMul, 1);
        dealt += d;
        per[i].own += d;
      } else if (b.kind === 'ren') {
        const d0 = dmg(b, i, boostMul, 1);
        dealt += d0;
        per[i].own += d0;
        field.enemies.forEach((o, t) => {
          if (t === i) return;
          const d = dmg(b, t, 1 + (b.boost || 0) + (b.equipBoost || 0), 0.5);
          dealt += d;
          per[t].splash += d;
        });
      }
      bombDamage.set(b, dealt);
    }
  });
  const perEnemy = per.map((p, i) => {
    const total = p.own + p.ring + p.splash;
    // 撃破判定は蘇生込みの実効HPで見る（一度の爆発で蘇生分まで
    // 削り切らなければ倒せない）。シフト後に数値化できない軽減が
    // ある敵は、軽減を反映していない判定であることを uncertain で
    // 伝える（表示側で明示する）。
    const effHp = effectiveHpOf(field.enemies[i]);
    const hp = field.enemies[i].hp;
    return {
      ...p, total,
      kills: typeof effHp === 'number' && total >= effHp,
      shortfall: typeof effHp === 'number' ? Math.max(0, effHp - total) : null,
      effHp,
      reviveHp: typeof effHp === 'number' && typeof hp === 'number' ? effHp - hp : 0,
      uncertain: Boolean(field.enemies[i].revive && field.enemies[i].revive.shift
        && field.enemies[i].revive.shift.unknownDamage),
      defDownPct: defDownTotal(field.enemies[i]),
      weakActive: activeDebuffs(field.enemies[i]).some((d) => d.type === '虚弱'),
      weakTypes: weakTypeCount(field.enemies[i]),
      effDef: effectiveDef(field.enemies[i]),
    };
  });
  const bombDamages = [];
  field.enemies.forEach((e, i) => {
    for (const b of e.bombs) {
      bombDamages.push({ enemy: i, bomb: b, damage: bombDamage.get(b) || 0 });
    }
  });
  return {
    simulCount,
    factor,
    perEnemy,
    bombDamages,
    allKilled: perEnemy.every((p) => p.kills),
    totalDamage: perEnemy.reduce((s, p) => s + p.total, 0),
  };
}

function fieldSignature(field) {
  return JSON.stringify(field.enemies.map((e) => [
    e.bombs.map((b) => [
      b.key, b.kind, b.mult, b.count, b.boost, b.selfBoost, b.equipBoost,
      typeof b.placedW === 'number' ? b.placedW : -1, b.hypo ? 1 : 0,
    ]),
    (e.debuffs || []).map((d) => [d.key, d.type, d.pct, d.appliedTurn, d.turns]),
  ])) + (field.secretUsed ? '|S' : '')
    + `|U${JSON.stringify(field.useCounts || {})}`;
}

// ---- おまかせ探索の物差し ----
// 材料の見込み: 防御の高い敵では序盤の実ダメージが全て0になり、
// ダメージだけでは手を比べられない。ボム1個の見込みは、起爆
// ダメージの素（(100+Lv×15) の 1150 を 100 で割った値）を単価に
// 数える。速・重は倍率×11.5、錬は素材が1つ増えるごとに単価が
// 1.75 ずつ上がる（錬成補正 Lv70×2.5=175 の 1/100）。
function bombPotential(b) {
  const boostMul = 1 + (b.boost || 0) + (b.selfBoost || 0) + (b.equipBoost || 0);
  return (b.kind === 'ren'
    ? (11.5 + 1.75 * Math.min(b.count || 0, REN_COUNT_CAP)) * b.mult
    : b.mult * 11.5) * boostMul;
}

function enemyMaterial(e) {
  return e.bombs.reduce((s, b) => s + bombPotential(b), 0);
}

// ビーム探索の層に残す候補の評価（実ダメージ+材料の見込み）。
function compositionScore(field, preview) {
  let s = 0;
  field.enemies.forEach((e, i) => {
    const p = preview.perEnemy[i];
    const hp = typeof e.hp === 'number' ? effectiveHpOf(e) : p.total;
    s += Math.min(p.total, hp);
    s += enemyMaterial(e) * (p.total < hp ? 0.05 : 0.025);
  });
  return s;
}

// ---- 手順の重さ（設計書 hbomb-redesign-2026-11-28 の物差し） ----
// 重さ＝その手を撃てる状態にするまでの手数。
// ・スキル＝1、特性のボム（free）＝0、オーブ＝1（同じオーブの
//   2回目以降は +CT）。
// ・奥義・覚醒スキル・秘奥義＝「ゲージを溜め直す手数+1」。
//   本人の覚醒補助がある分だけ溜め直しは軽くなる:
//   - ゲージを奪う手: 1手で対象の数だけ増えるため、必要手数は
//     ゲージ数÷1手の増加分（切り上げ）×その手の重さ。
//   - 覚醒状態にするオーブ: そのオーブ1手で満ちる。
//   - リヴァイアサンME（Hボム付与で覚醒+1）が効くメンバーは、
//     手順の中でボムを置きながら貯まる分を見込んで半分
//     （切り上げ）を上限にする（近似）。
// 例: ウァプラR（ゲージ3・スキルの奪掠＋は列の敵全員から奪う）
// は、敵3体の列なら1手でゲージが満ち、奥義の重さは名目4でなく
// 2になる。「重⇆錬のサイクルが得意／苦手」はこの差として現れる。
function meGaugeMemberIds(data, members) {
  const leader = members.find((m) => m.slotIndex === 2);
  if (!data || !leader || !data.me) return new Set();
  const set = new Set();
  for (const e of data.me.gaugeOnBomb || []) {
    if (e.leaderId !== leader.id) continue;
    const slotIdx = ME_SLOT_KEYS.indexOf(e.slot);
    const m = members.find((mm) => mm.slotIndex === slotIdx);
    if (!m) continue;
    const styleCond = String(e.condition || '').split('+').map((s) => s.trim())
      .find((s) => ['ラッシュ', 'カウンター', 'バースト'].includes(s));
    if (styleCond && m.style !== styleCond) continue;
    set.add(m.id);
  }
  return set;
}

export function weightProfiles(data, members, enemies) {
  const { rowOf } = formationLayout(enemies || []);
  const rowSizes = {};
  (enemies || []).forEach((_, i) => {
    rowSizes[rowOf[i]] = (rowSizes[rowOf[i]] || 0) + 1;
  });
  const maxRow = Math.max(1, ...Object.values(rowSizes));
  const meSet = meGaugeMemberIds(data, members);
  const profiles = new Map();
  for (const m of members) {
    const rec = data && data.megido ? data.megido[m.id] : null;
    const gaugeMax = typeof m.gaugeMax === 'number' ? m.gaugeMax
      : (rec && typeof rec.gauge === 'number' ? rec.gauge : 0);
    // 溜め直しの既定は通常の行動で1ずつ（=ゲージ数）。
    let refill = gaugeMax;
    for (const c of memberActions(data, m)) {
      const a = c.action;
      if (a.gaugeUse || a.secret) continue;
      const w = a.free ? 0 : 1;
      if (a.setsAwakened) refill = Math.min(refill, w);
      if (a.steal && gaugeMax > 0) {
        const gain = a.range === 'all' ? (enemies || []).length
          : a.range === 'row' ? maxRow : 1;
        if (gain > 0) refill = Math.min(refill, Math.ceil(gaugeMax / gain) * w);
      }
    }
    if (meSet.has(m.id) && gaugeMax > 0) {
      refill = Math.min(refill, Math.ceil(gaugeMax / 2));
    }
    profiles.set(m.id, { gaugeMax, refill });
  }
  return profiles;
}

// 1手の重さ。orbUseCount はそのメンバーのオーブの使用済み回数。
export function handWeightOf(ctx, profile, orbUseCount = 0) {
  const a = ctx.action;
  if (a.free) return 0;
  if (a.medium === 'オーブ') return orbUseCount > 0 ? 1 + (ctx.orbCt || 0) : 1;
  if (a.gaugeUse || a.secret) return profile ? 1 + profile.refill : 1;
  return 1;
}

// 名前引きの重さ（テスト・表示の確認用）。
export function handWeight(data, members, enemies, memberId, actionKey, orbUseCount = 0) {
  const m = (members || []).find((mm) => mm.id === memberId);
  if (!m) return null;
  const ctx = memberActions(data, m).find((c) => c.action.key === actionKey);
  if (!ctx) return null;
  return handWeightOf(ctx, weightProfiles(data, members, enemies).get(memberId), orbUseCount);
}

function orbKeyOf(ctx) {
  return `${ctx.member.id}|${ctx.member.orbId}`;
}

// ---- 一手の効き（設計書の物差し、経路は3本） ----
// 倍率の伸び: 場のボムの「基礎×倍率」の増分を、今の同時爆破
//   補正で換算する。基礎は Lv70 の 1,150、錬は素材1つごとに
//   錬成補正 175 が基礎に足される（錬成はプールを確定させる
//   手として、自分の倍率と錬成補正の両方で数える）。倍率の
//   上限50は錬成の計算側で既に頭打ちになっている。
// 個数の伸び: 同時爆破の個数+1で補正が+0.1上がり、場の素
//   ダメージ合計の10%が増える。列への付与は列の人数分。
// 強化の伸び: 既存ボムの上昇分が増えた分×そのボムの今の
//   ダメージ（上昇は (1+上昇合計) の比で効くため増分は
//   分母で割る）。場が育つほど太くなる。
// capped は実ダメージ（敵HPで頭打ち）の増分で、防御の壁を
// 越える手（防御力低下など）の効きを拾うために足す。
function bombBaseOf(b) {
  return 1150 + (b.kind === 'ren' ? Math.min(b.count || 0, REN_COUNT_CAP) * 175 : 0);
}

function bombPowerRaw(field) {
  let s = 0;
  for (const e of field.enemies) for (const b of e.bombs) s += bombBaseOf(b) * b.mult;
  return s;
}

function cappedDamageOf(field, preview) {
  let s = 0;
  field.enemies.forEach((e, i) => {
    const hp = typeof e.hp === 'number' ? effectiveHpOf(e) : preview.perEnemy[i].total;
    s += Math.min(preview.perEnemy[i].total, hp);
  });
  return s;
}

export function handGainBreakdown(beforeField, beforePreview, afterField, afterPreview) {
  const mult = (bombPowerRaw(afterField) - bombPowerRaw(beforeField)) * beforePreview.factor;
  const count = (afterPreview.simulCount - beforePreview.simulCount) * 0.1
    * (beforePreview.factor > 0 ? beforePreview.totalDamage / beforePreview.factor : 0);
  let enhance = 0;
  const beforeDmg = new Map();
  for (const d of beforePreview.bombDamages || []) {
    beforeDmg.set(`${d.enemy}|${d.bomb.key}|${d.bomb.kind}|${d.bomb.mult}`, d);
  }
  afterField.enemies.forEach((e, i) => {
    for (const b of e.bombs) {
      const prev = beforeDmg.get(`${i}|${b.key}|${b.kind}|${b.mult}`);
      if (!prev) continue;
      const dBoost = (b.boost || 0) - (prev.bomb.boost || 0);
      if (dBoost <= 0) continue;
      const denom = 1 + (prev.bomb.boost || 0) + (prev.bomb.selfBoost || 0)
        + (prev.bomb.equipBoost || 0);
      enhance += (prev.damage * dBoost) / denom;
    }
  });
  const capped = cappedDamageOf(afterField, afterPreview)
    - cappedDamageOf(beforeField, beforePreview);
  return { mult, count, enhance, capped, total: mult + count + enhance + capped };
}

// ---- 導火線の締切（設計書の制約） ----
// ボムは置いた時点（重さ累計）から導火線×5手（1ターン≒
// 味方全体で5手）の窓のうちに起爆しなければならない。手順の
// 重さ合計が窓を超える手順は不成立として捨てる。帰結として、
// 導火線の短いボム（速）は手順の後ろに置く手順だけが生き残る。
export function fuseWindowOk(bombs, totalWeight) {
  return (bombs || []).every((b) => typeof b.placedW !== 'number'
    || b.placedW + (b.fuse || 0) * 5 >= totalWeight);
}

function fieldDeadlineOk(field, totalWeight) {
  return field.enemies.every((e) => fuseWindowOk(e.bombs, totalWeight));
}

// ---- おまかせ探索（倒せる手順） ----
// 場の状態だけを見る。目的は最軽量・最適解ではなく「倒せる
// 手順が存在するなら、倒せる手順を返す」こと（設計書
// 2026-11-28 の確定）。選択基準は軽さより型・単純さ・余裕:
// - 第1段階は型に沿った貪欲。錬の担い手（索引上メギド4体だけ）
//   の錬成は重さ1〜数手で倍率経路が最も太く、効率（効き÷重さ）
//   の順に選ぶだけで「1体に畳む」型が自然に組み上がる。担い手
//   がいない編成では置く＋係数＋強化の型になる。止まる場所は
//   「全体が倒れる+乱数幅（±5%）の下振れに耐える余裕」が
//   付いたところで、最大ダメージや残り0ぴったりは狙わない。
// - 第2段階はビーム探索で倒せる手順を探す（同じ深さでは
//   余裕のある手順を優先）。
// - どちらでも倒せない時だけ自由な探索（最大ダメージ）に落ち、
//   未成立として返す。
// 全段階に導火線の締切が効く。秘奥義は計画全体で1回まで。
// 打ち切り: 全段階で展開回数の予算（budget）を共有し、超えたら
// その時点の最大ダメージの手順を返す（錬成だけを持つ編成の
// ように状態が際限なく増え続ける相手でも必ず返るための保証）。
// おまかせは手組みで置けない手を出さない（可否は applyAction
// の判定がそのまま担保する）。
export function solveComposition(data, members, enemies, opts = {}) {
  const maxDepth = opts.maxDepth || 32;
  const beamWidth = opts.beamWidth || 300;
  const budget = opts.budget || 200000;
  const staleLimit = opts.staleLimit || 5;
  const profiles = weightProfiles(data, members, enemies);
  const allCtxs = members.flatMap((m) => memberActions(data, m))
    .filter((c) => actionHasEffectAtAnyLevel(c.action));
  // 種類だけの行動は虚弱の数えにしか効かない。編成に虚弱の手が
  // 無ければ候補から外す（分岐の無駄と、効かない手の提示の防止）。
  const hasWeak = allCtxs.some((c) => actionSnapshots(c.action)
    .some((s) => s && s.debuff && s.debuff.weak));
  const ctxs = hasWeak ? allCtxs : allCtxs.filter((c) => !isTypesOnlyOverall(c.action));
  const stats = { expansions: 0, budgetHit: false };
  const spend = () => {
    stats.expansions += 1;
    if (stats.expansions > budget) { stats.budgetHit = true; return false; }
    return true;
  };
  const start = emptyField(enemies);
  const startNode = {
    field: start, hands: [], totalWeight: 0, orbUses: new Map(),
    preview: previewDetonation(start),
  };
  // 最大ダメージの記録（倒せない場合の答え）。
  let bestDamage = startNode;
  // 余裕つきの全滅: 全員が倒れ、かつ各自のダメージが実効HPの
  // 1/0.95 倍以上（乱数 -5% の下振れでも倒れる）。
  const killsWithMargin = (preview) => preview.allKilled && preview.perEnemy.every((p, i) => {
    const eff = effectiveHpOf(enemies[i]);
    return typeof eff !== 'number' || p.total >= eff / 0.95 - 1e-9;
  });
  const stripPlacedW = (field) => {
    const next = cloneField(field);
    for (const e of next.enemies) for (const b of e.bombs) delete b.placedW;
    return next;
  };
  const finish = (node, solved) => ({
    field: stripPlacedW(node.field), hands: node.hands, preview: node.preview,
    solved, stats, totalWeight: node.totalWeight,
  });
  if (startNode.preview.allKilled) return finish(startNode, true);
  // 列範囲の行動は、同じ列のどの敵を対象にしても結果が同じになる。
  // 展開は列の代表（最初の敵）だけに絞る（結果は変わらない）。
  const { rowOf } = formationLayout(enemies);
  const targetsFor = (ctx) => {
    if (ctx.action.range === 'all') return [0];
    if (ctx.action.range === 'row') {
      const reps = [];
      const seenRows = new Set();
      enemies.forEach((_, i) => {
        if (!seenRows.has(rowOf[i])) { seenRows.add(rowOf[i]); reps.push(i); }
      });
      return reps;
    }
    return enemies.map((_, i) => i);
  };
  // 1手進めた候補。新しく置かれたボムには、置いた時点の重さ
  // 累計を刻む。導火線の締切: 適用後に残ったボムの窓（置いた
  // 時点+導火線×5）を、この手までの重さ累計が超えていたら
  // その手順は不成立（錬成で消費されたボムの窓は消えるため、
  // 判定は残ったボムだけで行う）。
  const extend = (node, ctx, t) => {
    if (!spend()) return null;
    const w = handWeightOf(ctx, profiles.get(ctx.member.id),
      ctx.action.medium === 'オーブ' ? (node.orbUses.get(orbKeyOf(ctx)) || 0) : 0);
    const cum = node.totalWeight + w;
    const next = applyAction(node.field, ctx, t, 0);
    if (!next) return null;
    for (const e of next.enemies) {
      for (const b of e.bombs) {
        if (typeof b.placedW !== 'number') b.placedW = cum;
      }
    }
    if (!fieldDeadlineOk(next, cum)) return null;
    const orbUses = new Map(node.orbUses);
    if (ctx.action.medium === 'オーブ') {
      orbUses.set(orbKeyOf(ctx), (orbUses.get(orbKeyOf(ctx)) || 0) + 1);
    }
    const preview = previewDetonation(next);
    const cand = {
      field: next,
      hands: [...node.hands, {
        memberId: ctx.member.id, memberName: ctx.member.name,
        actionKey: ctx.action.key, medium: ctx.action.medium,
        name: ctx.action.name, target: t, secret: Boolean(ctx.action.secret),
        weight: w, cumWeight: cum,
      }],
      totalWeight: cum, orbUses, preview,
    };
    if (preview.totalDamage > bestDamage.preview.totalDamage) bestDamage = cand;
    return cand;
  };
  // 候補の生成: 適用できる手を効率（効き÷重さ）の高い順に
  // 並べる。場が変わらない手（同じ強化の重ね掛け等）は候補に
  // しない。予算切れは null。
  const candidatesOf = (node) => {
    const out = [];
    const curSig = fieldSignature(node.field);
    for (const ctx of ctxs) {
      for (const t of targetsFor(ctx)) {
        const cand = extend(node, ctx, t);
        if (!cand) { if (stats.budgetHit) return null; continue; }
        if (fieldSignature(cand.field) === curSig) continue;
        const breakdown = handGainBreakdown(node.field, node.preview, cand.field, cand.preview);
        const w = cand.hands[cand.hands.length - 1].weight;
        cand.breakdown = breakdown;
        cand.efficiency = w > 0 ? breakdown.total / w
          : (breakdown.total > 0 ? Number.POSITIVE_INFINITY : 0);
        out.push(cand);
      }
      if (stats.budgetHit) return null;
    }
    out.sort((a, b) => (b.efficiency - a.efficiency)
      || (b.breakdown.total - a.breakdown.total));
    return out;
  };

  // 第1段階: 型に沿った貪欲。効率の高い手を選び続け、余裕つき
  // で全体が倒れるところで止める。
  let greedy = startNode;
  {
    let node = startNode;
    while (node.hands.length < maxDepth && !killsWithMargin(node.preview)) {
      const cands = candidatesOf(node);
      if (!cands || !cands.length) break;
      const top = cands[0];
      if (!(top.breakdown.total > 1e-9)) break;
      node = top;
    }
    greedy = node;
  }
  if (greedy.preview.allKilled) return finish(greedy, true);

  const hooks = { ctxs, targetsFor, extend, stats, killsWithMargin };
  // 第2段階: ビーム探索で倒せる手順を探す。
  const killed = beamComposition(hooks, startNode, {
    maxDepth, beamWidth, staleLimit: Number.POSITIVE_INFINITY, mode: 'kill',
  });
  if (killed) return finish(killed, true);
  // 第3段階: 自由な探索（最大ダメージ）。展開のたびに最大
  // ダメージの記録は extend が更新しているため、ビームは
  // 探索の幅そのものとして使う。
  beamComposition(hooks, startNode, { maxDepth, beamWidth, staleLimit, mode: 'damage' });
  return finish(bestDamage, false);
}

// ビーム探索。第2段階（mode: 'kill'）は倒せる手順が出た深さで
// 返し（同じ深さでは余裕のある手順、次に軽い手順を優先）、
// 第3段階（mode: 'damage'）は最大ダメージの手順を返す。
// 層に残す候補は評価順・同時爆破の個数順・実ダメージ順の
// 3方向で保ち、ばらまき型の途中経過も落とさない。
function beamComposition(hooks, startNode, opts) {
  const { maxDepth, beamWidth, staleLimit, mode } = opts;
  const over = () => hooks.stats.budgetHit;
  let best = startNode;
  let layer = [startNode];
  let lastImproveDepth = 0;
  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const seen = new Map();
    for (const node of layer) {
      if (over()) break;
      for (const ctx of hooks.ctxs) {
        if (over()) break;
        for (const t of hooks.targetsFor(ctx)) {
          const cand = hooks.extend(node, ctx, t);
          if (!cand) continue;
          const sig = fieldSignature(cand.field);
          if (seen.has(sig)) continue;
          seen.set(sig, cand);
          if (cand.preview.totalDamage > best.preview.totalDamage) {
            best = cand;
            lastImproveDepth = depth;
          }
        }
      }
    }
    const nextLayer = [...seen.values()];
    if (!nextLayer.length) break;
    if (mode === 'kill') {
      const kills = nextLayer.filter((n) => n.preview.allKilled);
      if (kills.length) {
        kills.sort((a, b) => (Number(hooks.killsWithMargin(b.preview))
          - Number(hooks.killsWithMargin(a.preview)))
          || (a.totalWeight - b.totalWeight)
          || (b.preview.totalDamage - a.preview.totalDamage));
        return kills[0];
      }
    }
    if (over()) break;
    // 停滞の打ち切り: 最大ダメージが staleLimit 深さの間まったく
    // 伸びていないなら、それ以上手を重ねても届かないとみなす。
    if (depth - lastImproveDepth >= staleLimit) break;
    const keep = new Map();
    const put = (n) => keep.set(fieldSignature(n.field), n);
    [...nextLayer]
      .sort((a, b) => compositionScore(b.field, b.preview) - compositionScore(a.field, a.preview))
      .slice(0, beamWidth).forEach(put);
    [...nextLayer]
      .sort((a, b) => (b.preview.simulCount - a.preview.simulCount)
        || (b.preview.totalDamage - a.preview.totalDamage))
      .slice(0, Math.floor(beamWidth / 2)).forEach(put);
    [...nextLayer]
      .sort((a, b) => b.preview.totalDamage - a.preview.totalDamage)
      .slice(0, Math.floor(beamWidth / 2)).forEach(put);
    layer = [...keep.values()];
  }
  return mode === 'kill' ? null : best;
}

// ---- 手順の再生（表示用） ----
// 手組み・おまかせ共通。hands を先頭から適用して場を作り、
// 各行に「誰の・何を・どの敵に」+ その手での倍率（対象の敵の
// 倍率合計）と同時爆破補正の動き + 強化率 + 重さを付ける。
// 置いた順＝手順。ターン番号は付けない。適用できない手が出たら
// そこで止め、その行に理由を付ける（以降の行は出さない）。
export function procedureSteps(data, members, enemies, hands) {
  const profiles = weightProfiles(data, members, enemies);
  const ctxByMember = new Map();
  for (const m of members) {
    const map = new Map();
    for (const c of memberActions(data, m)) map.set(c.action.key, c);
    ctxByMember.set(m.id, map);
  }
  let field = emptyField(enemies);
  let preview = previewDetonation(field);
  const orbUses = new Map();
  let totalWeight = 0;
  let allOk = true;
  const steps = [];
  for (const hand of hands || []) {
    const member = (members || []).find((m) => m.id === hand.memberId);
    const ctx = member && ctxByMember.get(member.id)
      ? ctxByMember.get(member.id).get(hand.actionKey) : null;
    const target = typeof hand.target === 'number' ? hand.target : 0;
    const base = {
      memberId: hand.memberId,
      memberName: member ? member.name : (hand.memberName || ''),
      actionKey: hand.actionKey,
      medium: ctx ? ctx.action.medium : (hand.medium || ''),
      name: ctx ? ctx.action.name : (hand.name || ''),
      target,
      targetName: enemies[target] ? enemies[target].name : null,
    };
    if (!ctx) {
      steps.push({ ...base, ok: false, reason: '行動が引けません', weight: 0, cumWeight: totalWeight });
      allOk = false;
      break;
    }
    const orbCount = ctx.action.medium === 'オーブ' ? (orbUses.get(orbKeyOf(ctx)) || 0) : 0;
    const weight = handWeightOf(ctx, profiles.get(member.id), orbCount);
    const effBefore = effectiveAction(field, ctx, 0);
    const after = applyAction(field, ctx, target, 0);
    if (!after) {
      const chk = checkAction(field, ctx, target, { secretUsed: field.secretUsed });
      steps.push({
        ...base, ok: false, reason: chk.reason || '使えません',
        weight, cumWeight: totalWeight + weight,
      });
      allOk = false;
      break;
    }
    totalWeight += weight;
    for (const e of after.enemies) {
      for (const b of e.bombs) {
        if (typeof b.placedW !== 'number') b.placedW = totalWeight;
      }
    }
    const afterPreview = previewDetonation(after);
    const multSum = (f, idx) => f.enemies[idx].bombs.reduce((s, b) => s + b.mult, 0);
    steps.push({
      ...base,
      ok: true, reason: null, weight, cumWeight: totalWeight,
      multBefore: multSum(field, target), multAfter: multSum(after, target),
      factorBefore: preview.factor, factorAfter: afterPreview.factor,
      enhancePct: effBefore.enhance ? effBefore.enhance.pct : null,
      breakdown: handGainBreakdown(field, preview, after, afterPreview),
    });
    if (ctx.action.medium === 'オーブ') orbUses.set(orbKeyOf(ctx), orbCount + 1);
    field = after;
    preview = afterPreview;
  }
  return {
    steps, field, preview, totalWeight,
    allKilled: preview.allKilled,
    allOk,
    deadlineOk: allOk && fieldDeadlineOk(field, totalWeight),
  };
}

// ---- 仮のボム（任意倍率ボム） ----
// 「あと何倍あれば倒せるか」を探るための仮想ボム。倍率を
// 指定して置き、場では仮と分かる表示にする。基礎値は付与者
// Lv70基準で通常ボムと同じ式（起爆計算がそのまま使う）。
// おまかせの探索候補には入れない。結果の表示は、仮込みの
// 結果と実在の手だけの結果を必ず分ける（表示側の責務）。
export function applyHypothetical(field, enemyIdx, kind, mult) {
  const next = cloneField(field);
  const e = next.enemies[enemyIdx];
  if (!e) return field;
  e.bombs.push({
    key: 'hypo',
    kind,
    mult,
    lv: PLACER_LEVEL,
    count: 0,
    boost: 0,
    selfBoost: 0,
    equipBoost: 0,
    fuse: kind === 'fast' ? 2 : kind === 'ren' ? 9 : 7,
    placedTurn: 0,
    hypo: true,
    byName: '仮',
    medium: '',
    actionName: '仮のボム',
  });
  return next;
}

export function stripHypothetical(field) {
  const next = cloneField(field);
  for (const e of next.enemies) e.bombs = e.bombs.filter((b) => !b.hypo);
  return next;
}
