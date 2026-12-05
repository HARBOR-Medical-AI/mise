/**
 * @file Commander setup for the `context` command group.
 *
 * @module
 */

import { Command } from "commander";
import {
  FullContext,
  URLContext,
  UserContext,
  errorStack,
} from "@fnndsc/cumin";
import {
  context_getFull,
  context_getSingle,
  context_set as salsa_context_set,
  ContextOptions
} from "@fnndsc/salsa";
import chalk from "chalk";
// import Table from "cli-table3";
import { screen, border_draw, table_display, TableDataRow } from "../screen/screen.js";
import { chiliLog, chiliErrLog } from "../screen/output.js";

/** A single context key/value row for tabular display. */
interface ContextRow {
  Context: string;
  Value: string;
}


/**
 * Retrieves and formats ChRIS context information based on CLI options.
 *
 * @param options - CLI options for context retrieval.
 * @returns A formatted string of context information.
 */
async function context_get(options: ContextOptions): Promise<string> {
  const results: string[] = [];
  if (options.all) {
    return context_displayFull(options);
  } else {
    return context_displaySingle(options);
  }
}

/**
 * Retrieves and displays the full ChRIS context, including all users and their URLs.
 *
 * @param options - CLI options (currently only `all` is used to trigger this function).
 * @returns An empty string, as output is directly to console via `displayTable`.
 */
function context_displayFull(options: ContextOptions): string {
  const fullContext: FullContext = context_getFull();
  const currentUser: string | null = fullContext.currentUser;
  const currentURL: string | null = fullContext.currentURL;

  interface ContextRow extends TableDataRow {
    URL: string;
    Folder: string;
    Feed: string;
    Plugin: string;
    PACS: string;
    Token: string;
  }

  Object.entries(fullContext.users).forEach(
    ([user, userContext]: [string, UserContext]) => {
      const tableData: ContextRow[] = Object.entries(userContext.urls).map(
        ([url, urlContext]: [string, URLContext]): ContextRow => ({
          URL: url,
          Folder: urlContext.folder || "Not set",
          Feed: urlContext.feed || "Not set",
          Plugin: urlContext.plugin || "Not set",
          PACS: urlContext.pacsserver || "Not set",
          Token: urlContext.token ? "Set" : "Not set",
        })
      );

      // Apply highlighting
      tableData.forEach((row: ContextRow) => {
        if (row.URL === currentURL && user === currentUser) {
          (Object.keys(row) as Array<keyof ContextRow>).forEach((key) => {
            row[key] = chalk.cyan(row[key]);
          });
        }
      });

      table_display(tableData, ["URL", "Folder", "Feed", "Plugin", "PACS", "Token"], {
        title: {
          title: `User: ${user}`,
          justification: "center",
        },
      });
    }
  );
  return "";
}

/**
 * Builds the full context table rows for `singleContext`.
 *
 * @param singleContext - Current single context snapshot.
 * @returns Table rows for `screen.table_output`.
 */
function singleContextRows_build(singleContext: Awaited<ReturnType<typeof context_getSingle>>): ContextRow[] {
  return [
    { Context: "ChRIS URL", Value: singleContext.URL || "Not set" },
    { Context: "ChRIS User", Value: singleContext.user || "Not set" },
    { Context: "ChRIS Folder", Value: singleContext.folder || "Not set" },
    { Context: "ChRIS Feed", Value: singleContext.feed || "Not set" },
    { Context: "ChRIS Plugin", Value: singleContext.plugin || "Not set" },
    { Context: "PACS Server", Value: singleContext.pacsserver || "Not set" },
  ];
}

/** Mapping between a `context get` CLI option and its `SingleContext` field. */
interface SingleContextFieldSpec {
  /** CLI option flag name. */
  flag: keyof Pick<ContextOptions, "ChRISurl" | "ChRISuser" | "ChRISfolder" | "ChRISfeed" | "ChRISplugin" | "pacsserver">;
  /** Human-readable display label. */
  label: string;
  /** Property key on `SingleContext`. */
  key: "URL" | "user" | "folder" | "feed" | "plugin" | "pacsserver";
}

const SINGLE_CONTEXT_FIELDS: ReadonlyArray<SingleContextFieldSpec> = [
  { flag: "ChRISurl", label: "ChRIS URL", key: "URL" },
  { flag: "ChRISuser", label: "ChRIS User", key: "user" },
  { flag: "ChRISfolder", label: "ChRIS Folder", key: "folder" },
  { flag: "ChRISfeed", label: "ChRIS Feed", key: "feed" },
  { flag: "ChRISplugin", label: "ChRIS Plugin", key: "plugin" },
  { flag: "pacsserver", label: "PACS Server", key: "pacsserver" },
];

/**
 * Retrieves and displays a single ChRIS context (current context).
 *
 * @param options - CLI options for context retrieval (e.g., --full, --ChRISurl).
 * @returns A formatted string of context information, or an empty string if output handled by `screen.table_output`.
 */
async function context_displaySingle(options: ContextOptions): Promise<string> {
  const singleContext = await context_getSingle();

  if (options.full) {
    const tableData: ContextRow[] = singleContextRows_build(singleContext);
    chiliLog(
      screen.table_output(tableData, {
        head: ["Context", "Value"],
        columns: [
          { color: "yellow", justification: "right" },
          { color: "cyan", justification: "left" },
        ],
        title: {
          title: "ChRIS Context",
          justification: "center",
        },
      })
    );
    return ""; // screen.table directly outputs to console, so we return an empty string
  }

  const results: string[] = [];
  for (const field of SINGLE_CONTEXT_FIELDS) {
    if (options[field.flag]) {
      results.push(`${field.label}: ${singleContext[field.key] || "Not set"}`);
    }
  }
  if (results.length === 0) {
    results.push(
      "No specific context requested. Use --ChRISurl, --ChRISuser, --ChRISfolder, --ChRISfeed, --pacsserver, or --full"
    );
  }
  return results.join("\n");
}

/**
 * Sets various ChRIS context parameters based on CLI options.
 *
 * @param options - CLI options for setting context.
 * @returns A formatted string summarizing the context changes.
 */
async function context_set(options: ContextOptions): Promise<string> {
  const result = await salsa_context_set(options);
  if (!result.ok) {
    // border_draw only builds the string; it must be printed to reach the
    // user, otherwise the failure vanishes and context_set looks like a noop.
    const errors: string[] = errorStack.allOfType_get('error');
    chiliErrLog(border_draw(chalk.red(`ERROR: ${errors.join('\n')}`)));
    return "";
  }
  if (result.value.length === 0) {
    return "No context value was set. Use --ChRISurl, --ChRISuser, --ChRISFolder, --ChRISfeed, or --ChRISPlugin";
  }
  return result.value.join("\n");
}

/**
 * Sets up the 'context' command for the CLI program, allowing users to
 * get and set various ChRIS context parameters.
 *
 * @param program - The Commander.js program instance.
 */
export async function contextCommand_setup(program: Command): Promise<void> {
  const contextCommand: Command = program
    .command("context")
    .description("Manipulate the ChRIS context");

  contextCommand
    .command("get")
    .description("get information about the current context")
    .option("--ChRISurl", "get the ChRIS URL for this context")
    .option("--ChRISuser", "get the ChRIS user for this context")
    .option("--ChRISfolder", "get the current ChRIS Folder context")
    .option("--ChRISfeed", "get the current ChRIS Feed context")
    .option(
      "--ChRISplugin",
      "get the current ChRIS Plugin (or instance) context"
    )
    .option("--pacsserver", "get the current PACS server context")
    .option("--full", "get full current context")
    .option("--all", "get all contexts for current session")
    .action(async (options) => {
      const result: string = await context_get(options);
      chiliLog(result);
    });

  contextCommand
    .command("set")
    .description("set values for the ChRIS context")
    .option("--ChRISurl <url>", "set the ChRIS URL for this context")
    .option("--ChRISuser <user>", "set the ChRIS user for this context")
    .option("--ChRISfolder <folder>", "set the current ChRIS Folder context")
    .option("--ChRISfeed <feedID>", "set the current ChRIS Feed context")
    .option(
      "--ChRISplugin <pluginID>",
      "set the current ChRIS Plugin (or instance) context"
    )
    .option("--pacsserver <pacsserver>", "set the current PACS server context")
    .action(async (options) => {
      const result: string = await context_set(options);
      if (result.length) border_draw(result);
    });
}
