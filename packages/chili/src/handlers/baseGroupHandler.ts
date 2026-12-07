/**
 * @file Base class for resource command-group handlers.
 *
 * @module
 */

import { Command } from "commander";
import {
  FilteredResourceData,
  ChRISPluginGroup,
  ChRISFeedGroup,
  ChRISEmbeddedResourceGroup,
  ChRISPACSGroup,
  ListOptions,
  QueryHits,
  record_extract,
  errorStack,
  type CommandEnvelope,
  envelope_ok,
  envelope_error,
} from "@fnndsc/cumin";
import { CLIoptions, options_convertToParams } from "../utils/cli.js";
import { resourceColumns_removeDuplicates } from "../utils/resourceData.js";
import { table_display, table_render, border_draw, TableOptions } from "../screen/screen.js";
import * as util from "util";
import * as readline from "readline";
import { title } from "process";
import { Table } from "cli-table3";
import { chiliErrLog, chiliLog } from "../screen/output.js";

/**
 * Base handler for groups of ChRIS resources.
 * Provides common functionality for listing and deleting resources.
 */
export class BaseGroupHandler {
  assetName: string = "";
  displayOptions: TableOptions;
  // Null while a handler is registered but its ChRIS context has not yet been
  // resolved (lazy handlers build commands first and resolve the context only
  // when an action runs). Command registration never reads it; actions do.
  chrisObject:
    | ChRISPluginGroup
    | ChRISFeedGroup
    | ChRISEmbeddedResourceGroup<unknown>
    | ChRISPACSGroup
    | null;

  constructor(
    assetName: string,
    chrisObject:
      | ChRISPluginGroup
      | ChRISFeedGroup
      | ChRISEmbeddedResourceGroup<unknown>
      | ChRISPACSGroup
      | null = null
  ) {
    this.assetName = assetName;
    this.chrisObject = chrisObject;
    this.displayOptions = {
      title: { title: this.assetName, justification: "center" },
    };
  }

  /**
   * The resolved ChRIS context, for use inside actions. Throws if read before
   * the context has been set — a lazy handler must resolve its context before
   * an action dereferences it.
   */
  private get chrisObjectResolved():
    | ChRISPluginGroup
    | ChRISFeedGroup
    | ChRISEmbeddedResourceGroup<unknown>
    | ChRISPACSGroup {
    if (!this.chrisObject) {
      throw new Error(
        `ChRIS context for '${this.assetName}' is not available in the current context.`
      );
    }
    return this.chrisObject;
  }

  /**
   * Lists ChRIS resources based on provided CLI options.
   *
   * @param options - CLI options for filtering and pagination.
   */
  async resources_list(options: CLIoptions): Promise<void> {
    try {
      // Parse fields to handle column width specifiers (e.g., "name:20")
      const columnWidths: Record<string, number> = {};
      if (options.fields) {
        const fields: string[] = options.fields.split(',').map(f => f.trim());
        const cleanFields: string[] = [];
        
        fields.forEach(field => {
          const parts: string[] = field.split(':');
          if (parts.length === 2 && !isNaN(Number(parts[1]))) {
            const fieldName: string = parts[0];
            const width: number = Number(parts[1]);
            columnWidths[fieldName] = width;
            cleanFields.push(fieldName);
          } else {
            cleanFields.push(field);
          }
        });
        
        options.fields = cleanFields.join(',');
      }

      const params: ListOptions = options_convertToParams(options);
      const results: FilteredResourceData | null =
        await this.chrisObjectResolved.asset.resources_listAndFilterByOptions(params);

      if (!results) {
        chiliErrLog(
          `No ${this.assetName} resources found. Perhaps check your current context?`
        );
        return;
      }

      if (results.tableData.length === 0) {
        chiliLog(`No ${this.assetName} found matching the criteria.`);
      } else {
        const uniqueResults: FilteredResourceData = resourceColumns_removeDuplicates(results);
        
        // Construct column options based on parsed widths
        const columns = uniqueResults.selectedFields.map(field => {
           const width: number = columnWidths[field];
           return width ? { width } : {};
        });

        if (options.csv) {
          // CSV Output
          const header: string = uniqueResults.selectedFields.map(h => `"${h.toUpperCase()}"`).join(',');
          const rows: string = uniqueResults.tableData.map(row => {
             return uniqueResults.selectedFields.map(field => {
               const val: unknown = (row as Record<string, unknown>)[field];
               return `"${String(val !== undefined ? val : '').split('"').join('""')}"`;
             }).join(',');
          }).join('\n');
          chiliLog(header + '\n' + rows);
        } else if (options.table) {
          // Explicit Table format (with borders and title)
          table_display(
            uniqueResults.tableData,
            uniqueResults.selectedFields,
            {
              ...this.displayOptions,
              columns: columns,
              typeColors: {
                string: "green",
                number: "yellow",
                boolean: "cyan",
                object: "magenta"
              }
            }
          );
        } else {
          // Default: Aligned, colorized, borderless list (no title)
          table_display(
            uniqueResults.tableData,
            uniqueResults.selectedFields,
            {
              borderless: true,
              columns: columns,
              typeColors: {
                string: "green",
                number: "yellow",
                boolean: "cyan",
                object: "magenta"
              }
            }
          );
        }
      }
    } catch (error: unknown) {
      chiliLog(errorStack.stack_search(this.assetName)[0]);
    }
  }

  /**
   * Lists available fields for the current ChRIS resource type.
   */
  async resourceFields_list(): Promise<void> {
    try {
      const results = await this.chrisObjectResolved.asset.resourceFields_get();

      if (!results) {
        chiliErrLog(
          `An error occurred while fetching resource fields for ${this.assetName}.`
        );
        return;
      }

      if (results.fields.length === 0) {
        chiliLog(`No resource fields found for ${this.assetName}.`);
      } else {
        table_display(results.fields, ["fields"]);
      }
    } catch (error: unknown) {
      chiliLog(errorStack.stack_search(this.assetName)[0]);
    }
  }

  /**
   * Renders available fields for the current ChRIS resource type as an envelope.
   *
   * Sans-I/O counterpart to {@link resourceFields_list} — returns the rendered
   * text instead of printing it, so hosted surfaces can carry it over the wire.
   *
   * @returns An envelope carrying the field listing or an error.
   */
  async resourceFields_render(): Promise<CommandEnvelope> {
    try {
      const results = await this.chrisObjectResolved.asset.resourceFields_get();

      if (!results) {
        return envelope_error('', undefined, `An error occurred while fetching resource fields for ${this.assetName}.\n`);
      }

      if (results.fields.length === 0) {
        return envelope_ok(`No resource fields found for ${this.assetName}.\n`);
      }
      return envelope_ok(table_render(results.fields, ["fields"]));
    } catch (error: unknown) {
      const stacked: string | undefined = errorStack.stack_search(this.assetName)[0];
      return envelope_error('', undefined, `${stacked ?? String(error)}\n`);
    }
  }

  /**
   * Prompts the user for confirmation before performing an operation.
   *
   * @param ID - The ID of the resource.
   * @param opName - The name of the operation.
   * @returns A Promise resolving to true if confirmed, false otherwise.
   */
  private async operation_confirm(ID: number, opName: string): Promise<boolean> {
    const rl: readline.Interface = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    return new Promise((resolve) => {
      rl.question(
        `Are you sure you want to ${opName} ${this.assetName} resource id ${ID}? (y/N) `,
        (answer) => {
          rl.close();
          resolve(answer.toLowerCase() === "y");
        }
      );
    });
  }

  /**
   * Prints details of a specific resource by its ID.
   *
   * @param ID - The ID of the resource.
   * @param fields - Optional comma-separated list of fields to display.
   */
  async resource_printGivenID(ID: number, fields?: string): Promise<void> {
    if (!fields) {
      if (this.chrisObject instanceof ChRISFeedGroup) {
        fields = "id,name,creation_date,owner_username";
      } else {
        fields = "";
      }
    }
    await this.resources_list({
      fields: fields,
      search: `id: ${ID}`,
    });
  }

  /**
   * Prompts the user to continue an operation after displaying resource info.
   *
   * @param ID - The ID of the resource.
   * @param operation - The name of the operation.
   * @param fields - Optional comma-separated list of fields to display.
   * @returns A Promise resolving to true if confirmed, false otherwise.
   */
  async user_confirmContinuation(
    ID: number,
    operation: string,
    fields?: string
  ): Promise<boolean> {
    await this.resource_printGivenID(ID);
    const confirmed: boolean = await this.operation_confirm(ID, operation);
    return confirmed;
  }

  /**
   * Generates an "OK" or "Failed" message based on a boolean condition.
   *
   * @param obj - The object to check (truthy implies OK).
   * @param failureNotice - Optional custom failure message.
   * @returns The formatted status message.
   */
  msg_OKorNot(obj: unknown, failureNotice?: string): string {
    let failMessage: string;
    if (!failureNotice) {
      failMessage = "[ Failed ]";
    } else {
      failMessage = failureNotice;
    }
    if (obj) {
      return "[ OK ]";
    } else {
      return failMessage;
    }
  }

  /**
   * Checks, confirms (unless `force`), and deletes a single resource ID.
   *
   * @param id - Resource ID to delete.
   * @param force - True to skip confirmation prompt.
   */
  private async resourceItem_checkAndDelete(id: number, force: boolean): Promise<void> {
    const searchResults: FilteredResourceData | null =
      await this.chrisObjectResolved.asset.resources_listAndFilterByOptions({ id });
    chiliLog(border_draw(`checking ${this.assetName} id ${id} ... ${this.msg_OKorNot(searchResults)}`));
    if (!force && !(await this.user_confirmContinuation(id, "delete"))) {
      return;
    }
    await this.chrisObjectResolved.asset.resourceItem_delete(id);
    border_draw(`deleting ${this.assetName} id ${id} ... ${this.msg_OKorNot(true)}`);
  }

  /**
   * Deletes ChRIS resources by their IDs.
   *
   * @param IDs - An array of resource IDs to delete.
   * @param force - If true, bypasses user confirmation.
   * @returns A Promise resolving to true on success, false on failure.
   */
  async resources_delete(IDs: number[], force: boolean): Promise<boolean> {
    for (const id of IDs) {
      try {
        await this.resourceItem_checkAndDelete(id, force);
      } catch (error: unknown) {
        chiliErrLog(`${error}`);
        return false;
      }
    }
    return true;
  }

  /**
   * Retrieves resource IDs based on search options.
   *
   * @param options - CLI options for searching.
   * @returns A Promise resolving to an array of IDs or null if no matches.
   */
  async IDs_getFromSearch(options: CLIoptions): Promise<number[] | null> {
    const params: ListOptions = options_convertToParams(options);
    const searchResults: FilteredResourceData | null =
      await this.chrisObjectResolved.asset.resources_listAndFilterByOptions(params);
    if (!searchResults) {
      return null;
    }
    const queryHits: QueryHits = record_extract(
      searchResults.tableData,
      "id"
    );
    return queryHits.hits as number[];
  }

  /**
   * Handles the deletion of resources based on CLI options.
   *
   * @param options - CLI options including search terms and force flag.
   */
  async delete_handle(options: CLIoptions): Promise<void> {
    if (typeof options.search === "string") {
      const parsed: ListOptions = options_convertToParams(options);
      const filterKeys: string[] = Object.keys(parsed).filter(
        (key: string): boolean => key !== "limit" && key !== "offset" && key !== "fields" && parsed[key] !== undefined
      );
      if (filterKeys.length === 0) {
        chiliErrLog(`Refusing to delete ${this.assetName}: search '${options.search}' parsed to zero key:value filters.`);
        return;
      }
    }
    let nIDs: number[] | null;
    nIDs = await this.IDs_getFromSearch(options);
    if (!nIDs) {
      chiliErrLog(`No ${this.assetName} matched the search criteria.`);
      return;
    }
    if (nIDs) {
      await this.resources_delete(nIDs, options.force as boolean);
    }
  }

  /**
   * Creates a standard list command with all base options.
   * This method provides a consistent set of options across all resource types.
   *
   * @param actionHandler - The async function to execute when the command is invoked.
   * @returns A configured Command object with standard list options.
   */
  public baseListCommand_create(
    actionHandler: (options: CLIoptions) => Promise<void>
  ): Command {
    return new Command("list")
      .exitOverride()
      .description(`list ${this.assetName}`)
      .option("-p, --page <size>", "Page size (default 20)")
      .option(
        "-f, --fields <fields>",
        `comma-separated list of ${this.assetName} fields to display`
      )
      .option(
        "-s, --search <searchTerms>",
        `search for ${this.assetName} using comma-separated key-value pairs`
      )
      .option("--sort <field>", "Sort by field (name, size, date, owner, etc.)")
      .option("-r, --reverse", "Reverse sort order")
      .option("--table", "Output in table format with headers")
      .option("--csv", "Output in CSV format (overrides --table)")
      .action(actionHandler);
  }

  /**
   * Sets up the Commander.js commands for resource listing and deletion.
   *
   * @param program - The Commander.js program instance.
   */
  command_setup(program: Command): void {
    const command: Command = program
      .command(this.assetName)
      .description(`Interact with a group of ChRIS ${this.assetName}`);

    command.addCommand(
      this.baseListCommand_create(async (options: CLIoptions) => {
        await this.resources_list(options);
      })
    );

    command
      .command("fieldslist")
      .description(`list the ${this.assetName} resource fields`)
      .action(async () => {
        await this.resourceFields_list();
      });

    command
      .command("delete <searchable>")
      .description(
        `delete target ${this.assetName} resolved from '++' separated <searchable>, i.e. "id:77++id:33"`
      )
      .option(
        "-f, --force",
        `force the deletion without prompting for user confirmation`
      )
      .action(async (searchable: string, options: CLIoptions) => {
        const searchParts: string[] = searchable.split("++").map((part) => part.trim());
        // chiliLog(`searchParts = ${searchParts}`);
        for (const searchPart of searchParts) {
          const currentOptions: CLIoptions = {
            ...options,
            search: searchPart,
          };
          await this.delete_handle(currentOptions);
        }
      });
  }
}
