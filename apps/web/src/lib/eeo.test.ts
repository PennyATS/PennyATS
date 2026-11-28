import assert from "node:assert/strict";
import test from "node:test";
import { parseEeo } from "./eeo";

test("self-identification accepts only listed optional values", () => {
  const skipped = new FormData();
  skipped.set("eeoGender", "");
  skipped.set("eeoRaceEthnicity", "");
  assert.equal(parseEeo(skipped), null);

  const chosen = new FormData();
  chosen.set("eeoGender", "Woman");
  chosen.set("eeoRaceEthnicity", "Asian");
  assert.deepEqual(parseEeo(chosen), { gender: "Woman", raceEthnicity: "Asian" });

  chosen.set("eeoRaceEthnicity", "unexpected value");
  assert.equal(parseEeo(chosen), null);
});
