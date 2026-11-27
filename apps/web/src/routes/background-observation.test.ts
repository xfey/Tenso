import { expect, it } from "vitest";
import { createObservationSchedule, observationInterval } from "./background-observation.js";

it("has no extra selected-project or hidden-window timer and slows idle observations", () => {
  expect(observationInterval({ active: true, visible: true })).toBe(false);
  expect(observationInterval({ visible: false, running: true })).toBe(false);
  expect(observationInterval({ visible: true, running: true })).toBe(15000);
  expect(observationInterval({ visible: true })).toBe(60000);
});
it("backs off distinct failures, not render count, and recovers after success", () => {
  const schedule = createObservationSchedule(),
    options = { visible: true };
  expect(schedule({ dataUpdatedAt: 1, errorUpdatedAt: 2 }, options)).toBe(60000);
  expect(schedule({ dataUpdatedAt: 1, errorUpdatedAt: 2 }, options)).toBe(60000);
  expect(schedule({ dataUpdatedAt: 1, errorUpdatedAt: 3 }, options)).toBe(120000);
  expect(schedule({ dataUpdatedAt: 1, errorUpdatedAt: 4 }, options)).toBe(240000);
  expect(schedule({ dataUpdatedAt: 1, errorUpdatedAt: 5 }, options)).toBe(300000);
  expect(schedule({ dataUpdatedAt: 6, errorUpdatedAt: 5 }, options)).toBe(60000);
});
