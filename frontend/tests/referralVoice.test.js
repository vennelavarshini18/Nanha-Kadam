import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { referralContext, selectReferralFacility } from "../src/lib/referrals.js";
import { referralVoiceText, selectLocalHindiVoice } from "../src/lib/referralVoice.js";

const cases = [
  [{ tier: "GREEN" }, /सामान्य स्वास्थ्य जाँच/, /आप चाहें तो/],
  [{ tier: "YELLOW", trigger: "MISSED_VACCINE" }, /तय टीका बाकी/, /टीकाकरण कार्ड/],
  [{ tier: "YELLOW", l1Class: "MAM" }, /बढ़त और पोषण/, /वजन और लंबाई का रिकॉर्ड/],
  [{ tier: "RED" }, /आज ही स्वास्थ्य जाँच/, /आज ही स्वास्थ्य कार्यकर्ता/],
  [{ tier: "RED", l1Class: "SAM" }, /गंभीर कुपोषण के संकेत/, /आशा कार्यकर्ता/],
];

test("each ward personalizes all five Hindi messages with the child, centre and next step", () => {
  for (let number = 1; number <= 5; number += 1) {
    const wardId = `ward_${number}`;
    const url = new URL(`../public/seeds/${wardId}.json`, import.meta.url);
    const { tables } = JSON.parse(readFileSync(url, "utf8"));
    const [child] = tables.children;
    const ward = tables.ward.find((row) => row.ward_id === wardId);
    for (const [risk, reason, step] of cases) {
      const context = referralContext(risk);
      const facility = selectReferralFacility(tables.facility, child.ward_id, context.type);
      const text = referralVoiceText({ child, ward, facility, context });
      assert.ok(text.includes(child.name_hi || child.name), wardId);
      assert.ok(text.includes(ward.name_hi || ward.name), wardId);
      assert.ok(text.includes((facility.name_hi || facility.name).replace(/\s*\((?:PHC|NRC)\)/gi, "")), wardId);
      assert.match(text, reason);
      assert.match(text, step);
      assert.doesNotMatch(text, /undefined|null/);
    }
  }
});

test("referral playback prefers an on-device Hindi voice and skips remote or other voices", () => {
  const remoteHindi = { lang: "hi-IN", localService: false };
  const english = { lang: "en-IN", localService: true };
  const hindi = { lang: "hi", localService: true };
  const hindiIndia = { lang: "hi-IN", localService: true };
  assert.equal(selectLocalHindiVoice([remoteHindi, english, hindi, hindiIndia]), hindiIndia);
  assert.equal(selectLocalHindiVoice([remoteHindi, english, hindi]), hindi);
  assert.equal(selectLocalHindiVoice([remoteHindi, english]), undefined);
});
