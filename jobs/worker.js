import { runMailJobs } from '../server/mail/run.js';

/**
 * nexus-jobs: the scheduled half of NEXUS. Pages Functions cannot run on a timer, so this small Worker shares the
 * same database and runs the sending job every few minutes. It has no web address of its own.
 */
export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runMailJobs(env).then((summary) => console.log(JSON.stringify({ job: 'mail', ...summary }))));
  },
};
