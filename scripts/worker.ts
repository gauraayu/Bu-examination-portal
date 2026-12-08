/**
 * Stand-alone background worker: `npm run worker`. Use it in production (with RUN_JOBS_IN_APP=false
 * on the web server) so long OCR and masking jobs never slow down page requests.
 * Several workers can run at once; each job is claimed by exactly one.
 */
import "../src/services/pipeline";
import "../src/services/evaluation";
import { startJobLoop } from "../src/lib/jobs";

console.log("BU evaluation portal worker started. Waiting for jobs…");
startJobLoop(2000);
setInterval(() => undefined, 1 << 30);
