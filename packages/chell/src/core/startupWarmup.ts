/**
 * @file The daemon's boot around the session's startup warm-up.
 *
 * The warm-up itself is the kernel's (brasa's `startupWarmup_run`): which
 * caches are restored and filled, in what order, behind the prompt or in
 * front of it. Here is what a daemon host adds: the blocking steps gate the
 * daemon (an exhausted one is the operator's to decide on before anything
 * binds), the steps warming behind the prompt settle on the readout with
 * the daemon already answering, and a boot on a terminal ends at a login.
 *
 * @module
 */
import {
  repl_question,
  type BrasaEngine,
  type DeferredWarmup,
  type PrefetchResult,
  type StartupWarmupCache,
  type StartupWarmupFlags,
  type StartupWarmupReporter,
  startupWarmup_run,
} from '@fnndsc/brasa';
import { daemon_launch, packageWebRoot_find, type DaemonLaunchInfo, hostControl_build, type HostControlInputs } from '@fnndsc/calypso';
import { CHELL_LAUNCH, daemonConsole_run, type DaemonConsoleTarget } from './daemonConsole.js';
import { logo_animateHalt } from '../lib/logo.js';
import { sink_set, StdoutSink, count_noun } from '@fnndsc/brasa';
import { TerminalProgressRenderer } from './progressRenderer.js';
import { BOOT_TAG_WIDTH } from '../lib/bootsequence.js';

/** Operator choice after a daemon exhausts its startup retries. */
export type DaemonWarmupFailureDecision = 'continue' | 'exit';

/** Injectable operator-decision seam for daemon warm-up failures. */
export type DaemonWarmupRecovery = (failures: string[]) => Promise<DaemonWarmupFailureDecision>;

/** Sentinel used to prevent CALYPSO from binding after the operator exits boot. */
class DaemonWarmupAbortedError extends Error {}

/**
 * Asks a terminal operator whether a daemon with incomplete caches may start.
 *
 * A non-interactive launch retains the existing availability-first behavior:
 * it starts degraded rather than hanging or silently terminating.
 *
 * @param failures - Labels of cache steps that exhausted their retries.
 * @returns Whether to start degraded or exit before binding the daemon.
 */
async function daemonWarmupFailure_decide(failures: string[]): Promise<DaemonWarmupFailureDecision> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return 'continue';
  try {
    const answer: string = await repl_question(
      `Warm-up incomplete (${failures.join(', ')}). Continue with degraded caches? [c]ontinue/[E]xit: `,
    );
    return /^(c|continue)$/i.test(answer.trim()) ? 'continue' : 'exit';
  } catch {
    return 'exit';
  }
}

/**
 * Warms a connected engine, publishes its daemon, then reports readiness.
 *
 * The blocking warm-up (`/bin`, the job index's first step) gates the
 * daemon: its failure is the operator's to decide on before anything binds.
 * The steps warming behind the prompt do not: the daemon listens and writes
 * its berth file while they run, so a door waiting on that file is not held
 * by a `/PUBLIC` listing or a cold PACS query index, and a surface that
 * attaches meanwhile is answered and told what is still warming. Engine
 * Ready is said when the last of them settles.
 *
 * @param engine - Connected BRASA engine to host.
 * @param user - Authenticated username used for feed warming.
 * @param flags - Resource caches selected by daemon boot flags.
 * @param interactive - Whether progress may use an interactive spinner.
 * @param reporter - Daemon boot status logger.
 * @param recovery - Asks the operator what to do after an exhausted warm-up.
 * @param hostControlInputs - The host-control policy inputs.
 * @param console - Puts a surface on this terminal once the daemon is up;
 *   the daemon console by default, replaceable under test.
 */
export async function daemonSession_run(
  engine: BrasaEngine,
  user: string | undefined,
  flags: StartupWarmupFlags,
  interactive: boolean,
  reporter: StartupWarmupReporter,
  recovery: DaemonWarmupRecovery = daemonWarmupFailure_decide,
  hostControlInputs: HostControlInputs = {},
  console: (target: DaemonConsoleTarget) => Promise<void> = daemonConsole_run,
): Promise<void> {
  try {
    // Warm-up runs before the daemon installs its own sink, so the engine is
    // still writing to this terminal — and a daemon boot is the one time
    // anyone watches it. Without a renderer the migrated spinner emits typed
    // events into StdoutSink's null renderer and the boot looks frozen.
    if (interactive) {
      sink_set(new StdoutSink(new TerminalProgressRenderer()));
    }
    const parsedPolicy = hostControl_build(hostControlInputs);
    if ('error' in parsedPolicy) {
      reporter.row_log('fail', 'Daemon', parsedPolicy.error);
      throw new DaemonWarmupAbortedError();
    }
    // What the gate leaves behind it: the steps still warming, and whether
    // the gate already said how the engine starts.
    const boot: { deferred: DeferredWarmup[]; gated: boolean } = { deferred: [], gated: false };
    const info: DaemonLaunchInfo = await daemon_launch(engine, async (): Promise<void> => {
      const cache: StartupWarmupCache = await startupWarmup_run(flags, user, interactive, reporter, true, BOOT_TAG_WIDTH);
      boot.deferred = cache.deferred;
      if (cache.failures.length === 0) {
        // The steps behind the prompt go on with the daemon listening.
        const warming: number = boot.deferred.length;
        reporter.row_log(
          warming === 0 ? 'ok' : 'pending',
          'Engine',
          warming === 0 ? 'Ready' : `${count_noun(warming, 'step')} warming behind the prompt; the daemon answers meanwhile`,
        );
        return;
      }

      boot.gated = true;

      if (await recovery(cache.failures) === 'exit') {
        reporter.row_log('fail', 'Engine', `Startup aborted after incomplete warm-up: ${cache.failures.join(', ')}`);
        throw new DaemonWarmupAbortedError();
      }
      reporter.row_log('fail', 'Engine', `Starting with incomplete warm-up: ${cache.failures.join(', ')}`);
    }, {
      hostControl: parsedPolicy.policy,
      // chell's surface is ARGUS: the bundle the installed @fnndsc/argus ships.
      webRoot: packageWebRoot_find('@fnndsc/argus', import.meta.url),
      // A browser's terminal runs this very chell, not one found on the path.
      surfaceLaunch: CHELL_LAUNCH,
    });

    // The addresses are printed: the pulse halts without a final repaint,
    // since its row arithmetic drifts over them, while the steps still
    // warming settle their rows beneath.
    if (interactive) logo_animateHalt();

    // The steps warming behind the prompt settle on the readout with the
    // daemon already answering. The login waits them out before it takes
    // the terminal, so every row the operator is left looking at reads
    // [ OK ] or [FAIL], never an open [PENDING] the console would cage
    // before it could finish. The wait is bounded: each step carries its
    // own retry budget.
    await Promise.allSettled(boot.deferred.map((step: DeferredWarmup): Promise<PrefetchResult> => step.settled));
    if (!boot.gated && boot.deferred.length > 0) reporter.row_log('ok', 'Engine', 'Ready');

    if (interactive) {
      // Boot is over, and ends the way a boot should: at a login. The
      // identity is already resolved, so the login is the attach, and this
      // terminal becomes the daemon's first surface.
      await console({ identity: info.identity, url: info.url, token: info.token });
    }
  } catch (error: unknown) {
    if (error instanceof DaemonWarmupAbortedError) {
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}
