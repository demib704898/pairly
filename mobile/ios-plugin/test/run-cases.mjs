// run-cases.mjs - execute policy-cases.json against the JS twin.
// The Swift test (SamplingPolicyTests.swift) reads the same fixture, so a
// disagreement between platforms shows up as a fixture the two cannot both pass.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SamplingPolicy, LIMITS } from './policy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(fs.readFileSync(path.join(here, 'policy-cases.json'), 'utf8'));

let passed = 0;
const failures = [];

for (const testCase of fixture.cases) {
  const policy = new SamplingPolicy();
  for (const [i, step] of testCase.steps.entries()) {
    const expected = testCase.expect[i];

    if (step.reset) {
      policy.reset();
      continue;
    }

    const actual = policy.decide({ lat: step.lat, lng: step.lng, accuracy: step.accuracy, t: step.t });
    try {
      assert.deepEqual(
        { accept: actual.accept, stationary: actual.stationary },
        { accept: expected.accept, stationary: expected.stationary },
        `${testCase.name} step ${i + 1}`,
      );
      passed++;
      console.log(`OK   ${testCase.name} [${i + 1}/${testCase.steps.length}]`);
    } catch (err) {
      failures.push(err.message);
      console.log(`FAIL ${err.message}  got=${JSON.stringify(actual)}`);
    }
  }
}

// Guard the constants themselves: a silent edit on one side would otherwise
// still pass every behavioural case.
const expectedLimits = {
  maxAccuracyMeters: 200,
  maxPlausibleSpeed: 90,
  stationaryRadiusMeters: 25,
  stationaryHeartbeat: 300,
};
const limitsOk = JSON.stringify(LIMITS) === JSON.stringify(expectedLimits);
console.log(`${limitsOk ? 'OK  ' : 'FAIL'} shared constants match the Android Sampler`);
if (!limitsOk) failures.push('LIMITS drifted from Sampler.java');
else passed++;

console.log();
console.log(`${passed}/${passed + failures.length} policy checks passed`);
if (failures.length) {
  for (const f of failures) console.error(' -', f);
  process.exit(1);
}
