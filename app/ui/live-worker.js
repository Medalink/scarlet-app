// The module Worker of the live Survey look. The page posts { id, bytes } with a map's detail file and gets back
// { id, ...part } messages in the order live-job.js describes, then { id, type: "done" } or { id, type: "error", message };
// { id, cancel: true } stops that job at its next step. Several jobs may be in flight; each only answers for its id.

import { prepareMap } from "./live-job.js";

const cancelled = new Set();
const running = new Set();

self.onmessage = async ({ data }) => {
  const { id } = data;
  if (data.cancel) {
    if (running.has(id)) cancelled.add(id);
    return;
  }
  running.add(id);
  try {
    const finished = await prepareMap(data.bytes, (part, transfer) => self.postMessage({ id, ...part }, transfer ?? []), () => cancelled.has(id));
    if (finished) self.postMessage({ id, type: "done" });
  } catch (e) {
    self.postMessage({ id, type: "error", message: String(e?.message ?? e) });
  } finally {
    running.delete(id);
    cancelled.delete(id);
  }
};
