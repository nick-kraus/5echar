import { isPlainObject, toNum, toNullableNum } from './http.js';

const FORMAT_ID = 'dnd5e-character-sheet';
const MAX_PORTRAIT_CHARS = 45000;
const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

function validateCharacterPayload(payload) {
  if (!isPlainObject(payload)) return 'Missing character payload object.';
  if (payload.format !== FORMAT_ID) return `Unrecognized format. Expected "${FORMAT_ID}".`;
  if (!Number.isInteger(payload.schemaVersion) || payload.schemaVersion < 1) {
    return 'Missing or invalid schemaVersion.';
  }
  if (!isPlainObject(payload.character)) return 'Missing character data.';
  return '';
}

function extractSummary(payload, clientSummary = null) {
  const c = isPlainObject(payload?.character) ? payload.character : {};
  const cs = isPlainObject(clientSummary) ? clientSummary : {};
  const ab = isPlainObject(c.abilities) ? c.abilities : {};
  const combat = isPlainObject(c.combat) ? c.combat : {};
  const status = isPlainObject(c.status) ? c.status : {};
  const sp = isPlainObject(c.spellcasting) ? c.spellcasting : {};
  const skills = isPlainObject(c.skills) ? c.skills : {};
  const skillOv = isPlainObject(c.skillOverrides) ? c.skillOverrides : {};
  const details = isPlainObject(c.details) ? c.details : {};

  const classes = Array.isArray(c.classes) && c.classes.length > 0
    ? c.classes.filter(isPlainObject)
    : [{ name: '', level: 1 }];
  const totalLevel = Math.max(
    1,
    classes.reduce((sum, cl) => sum + Math.max(1, Math.round(toNum(cl.level, 1))), 0)
  );
  const classSummary = classes
    .map(cl => {
      const nm = String(cl.name || '').trim();
      const lv = Math.max(1, Math.round(toNum(cl.level, 1)));
      return nm ? `${nm} ${lv}` : `Level ${lv}`;
    })
    .join(' / ');

  const abilityMod = key => Math.floor((Math.min(30, Math.max(1, Math.round(toNum(ab[key], 10)))) - 10) / 2);
  const pbAuto = Math.min(6, Math.ceil(Math.min(20, totalLevel) / 4) + 1);
  const pb = toNullableNum(c.proficiencyBonusOverride) ?? pbAuto;
  const dexMod = abilityMod('dex');
  const wisMod = abilityMod('wis');
  const percRank = Math.round(toNum(skills.perception, 0));
  const percTotal = toNullableNum(skillOv.perception) ?? (wisMod + percRank * pb);
  const spellAb = ['int', 'wis', 'cha'].includes(sp.ability) ? sp.ability : 'int';
  const spellAbMod = abilityMod(spellAb);
  const hasSpells = Boolean(
    String(sp.className || '').trim()
    || (Array.isArray(sp.cantrips) && sp.cantrips.length > 0)
    || (isPlainObject(sp.levels) && Object.values(sp.levels).some(l => isPlainObject(l) && (toNum(l.slotsTotal, 0) > 0 || (Array.isArray(l.spells) && l.spells.length > 0))))
    || (isPlainObject(sp.pactMagic) && toNum(sp.pactMagic.slotsTotal, 0) > 0)
    || toNullableNum(sp.saveDcOverride) !== null
  );

  const rawPortraitStr = typeof details.portrait === 'string' ? details.portrait.trim() : '';
  const portraitRaw = SAFE_IMAGE_DATA_URL_RE.test(rawPortraitStr) ? rawPortraitStr : '';
  const portrait = portraitRaw && portraitRaw.length <= MAX_PORTRAIT_CHARS ? portraitRaw : '';

  const pickInt = (key, fallback) => {
    const n = toNullableNum(cs[key]);
    return n !== null ? Math.round(n) : fallback;
  };
  const pickNullableInt = (key, fallback) => {
    if (key in cs) {
      if (cs[key] === null) return null;
      const n = toNullableNum(cs[key]);
      if (n !== null) return Math.round(n);
    }
    return fallback;
  };

  return {
    name: String(c.name ?? '').trim().slice(0, 120) || 'Unnamed Character',
    playerName: String(c.playerName ?? '').trim().slice(0, 80),
    classSummary: String(cs.classSummary || classSummary).slice(0, 120),
    totalLevel: Math.max(1, pickInt('totalLevel', totalLevel)),
    hpCurrent: pickInt('hpCurrent', Math.round(toNum(combat.hpCurrent, 0))),
    hpMax: Math.max(0, pickInt('hpMax', Math.round(toNum(combat.hpMax, 0)))),
    hpTemp: Math.max(0, pickInt('hpTemp', Math.round(toNum(combat.hpTemp, 0)))),
    ac: pickInt('ac', Math.round(toNum(combat.ac, 10))),
    passivePerception: pickInt('passivePerception', 10 + percTotal),
    spellSaveDc: pickNullableInt('spellSaveDc', hasSpells ? (toNullableNum(sp.saveDcOverride) ?? (8 + pb + spellAbMod)) : null),
    initiative: pickInt('initiative', toNullableNum(combat.initiativeOverride) ?? dexMod),
    speed: String(cs.speed ?? combat.speed ?? '30 ft').slice(0, 40),
    exhaustion: Math.min(6, Math.max(0, Math.round(toNum(status.exhaustion, 0)))),
    conditions: Array.isArray(status.conditions)
      ? status.conditions.filter(x => typeof x === 'string').map(x => x.slice(0, 32)).slice(0, 20)
      : [],
    concentration: String(status.concentration ?? '').trim().slice(0, 80),
    portrait
  };
}

export { FORMAT_ID, MAX_PORTRAIT_CHARS, SAFE_IMAGE_DATA_URL_RE, validateCharacterPayload, extractSummary };
