/**
 * @file Manages command groups and member operations for ChRIS files.
 *
 * This module defines the `FileGroupHandler` and `FileMemberHandler` classes,
 * which orchestrate CLI commands for lists of files and individual file operations.
 * It integrates various command modules to provide a cohesive interface.
 *
 * @module
 */
import { Command } from "commander";
import chalk from "chalk";
import { BaseGroupHandler } from "../handlers/baseGroupHandler.js";
import { CLIoptions, path_resolveChrisFs } from "../utils/cli.js";
import { FileController } from "../controllers/fileController.js";
import { files_create } from "../commands/fs/create.js";
import { FilteredResourceData, errorStack } from "@fnndsc/cumin";
import { resourceColumns_removeDuplicates } from "../utils/resourceData.js";
import { table_display } from "../screen/screen.js";
import { files_fetchList } from "../commands/files/list.js";
import { fileFields_fetch } from "../commands/files/fields.js";
import { files_searchByTerm, files_deleteById } from "../commands/files/delete.js";
import { prompt_confirm } from "../utils/ui.js";
import { files_viewContent } from "../commands/file/view.js";
import { fileList_render, FileResource } from "../views/file.js";
import { chiliErrLog, chiliExitCode_note, chiliLog } from "../screen/output.js";

/**
 * Handles commands related to groups of ChRIS files, links, or directories.
 */
export class FileGroupHandler {
  // Resolved lazily: only `share` needs a controller; list/fields/delete
  // re-resolve their context through standalone salsa helpers.
  private controller: FileController | null = null;
  readonly assetName: string;
  private readonly path?: string;

  private constructor(assetName: string, path?: string) {
    this.assetName = assetName;
    this.path = path;
  }

  /**
   * Creates a FileGroupHandler for an asset type. This performs no network work
   * and resolves no ChRIS context — command registration needs only the asset
   * name, and the controller is resolved lazily on first use (see
   * {@link controller_ensure}). Keeping setup cheap means an unrelated command
   * (or a directory that is not a ChRIS folder) pays no file-context cost.
   *
   * @param assetName - The type of asset to handle ('files', 'links', 'dirs').
   * @param path - Optional path within ChRIS FS the controller binds to;
   *   defaults to the current ChRIS folder context.
   * @returns A new FileGroupHandler instance.
   */
  static handler_create(assetName: string, path?: string): FileGroupHandler {
    return new FileGroupHandler(assetName, path);
  }

  /**
   * Lazily resolves and memoizes the FileController for this asset against the
   * bound path (or the current ChRIS context).
   *
   * @returns The controller, or null if the context cannot be resolved here
   *   (e.g. the current directory is not a ChRIS folder).
   */
  private async controller_ensure(): Promise<FileController | null> {
    if (!this.controller) {
      try {
        this.controller = await FileController.handler_create(this.assetName, this.path);
      } catch (error: unknown) {
        // The generic "no ChRIS context" message downstream must not eat the
        // real cause (auth failure, network, bad path).
        const msg: string = error instanceof Error ? error.message : String(error);
        errorStack.stack_push("warning", `Could not create file controller for ${this.path ?? "current context"}: ${msg}`);
        this.controller = null;
      }
    }
    return this.controller;
  }

  /**
   * Lists files, links, or directories using the new command logic.
   */
  async files_list(options: CLIoptions, path?: string): Promise<void> {
    try {
      const results: FilteredResourceData | null = await files_fetchList(options, this.assetName, path);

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
                          // cumin returns dynamic table rows (Record<string, unknown>[]);
                          // narrow to the FileResource view model at this boundary.
                          chiliLog(fileList_render(
                              uniqueResults.tableData as FileResource[],
                              uniqueResults.selectedFields,
                              { table: options.table, csv: options.csv }
                          ));
                      }    } catch (error: unknown) {
      const errors: string[] = errorStack.stack_search(this.assetName);
      if (errors.length > 0) {
        chiliLog(errors[0]);
      } else {
        const msg: string = error instanceof Error ? error.message : String(error);
        chiliErrLog(`Error: ${msg}`);

        interface AxiosLikeError {
          response?: {
            status?: number;
            [key: string]: unknown;
          };
        }
        const errObj: AxiosLikeError = error as AxiosLikeError;
        if (msg.includes("Internal server error") || (errObj && errObj.response && errObj.response.status === 500)) {
            chiliErrLog(chalk.yellow("\nHint: This indicates a problem on the ChRIS server (CUBE)."));
            chiliErrLog(chalk.yellow("      Please contact your system administrator or check the CUBE logs."));
            chiliErrLog(chalk.yellow("      To see full debug output, run the command again with CHILI_DEBUG=true:"));
            chiliErrLog(chalk.yellow("      CHILI_DEBUG=true chili ..."));
        }
      }
    }
  }

  /**
   * Lists file fields using the new command logic.
   */
  async files_fields(): Promise<void> {
    try {
      const fields: string[] | null = await fileFields_fetch(this.assetName);
      if (fields && fields.length > 0) {
        table_display(fields, ["fields"]);
      } else {
        chiliLog(`No resource fields found for ${this.assetName}.`);
      }
    } catch (error: unknown) {
      chiliLog(errorStack.stack_search(this.assetName)[0]);
    }
  }

  /**
   * Prompts (unless `force`) and deletes a single file-group item.
   *
   * @param item - File record to delete.
   * @param force - True to skip confirmation prompt.
   */
  private async fileItem_delete(item: Record<string, unknown>, force: boolean): Promise<void> {
    const displayName: unknown = item.fname || item.path || item.id;
    if (!item.id) {
      chiliErrLog(`Cannot delete item without ID. Details: ${JSON.stringify(item)}`);
      return;
    }
    chiliLog(`Preparing to delete ${this.assetName}: ID=${item.id}, Name=${displayName}`);
    if (!force && !(await prompt_confirm(`Are you sure you want to delete ${this.assetName} ${displayName} (ID: ${item.id})?`))) {
      return;
    }
    const success: boolean = await files_deleteById(item.id as number, this.assetName);
    if (success) {
      chiliLog(`Deleted ${this.assetName} ${item.id}`);
    } else {
      chiliErrLog(`Failed to delete ${this.assetName} ${item.id}`);
    }
  }

  /**
   * Deletes files using the new command logic.
   */
  async files_delete(searchable: string, options: CLIoptions): Promise<void> {
    const searchParts: string[] = searchable.split("++").map((part) => part.trim());
    for (const searchPart of searchParts) {
      const items: Record<string, unknown>[] = await files_searchByTerm(searchPart, this.assetName);
      if (items.length === 0) {
        chiliLog(`No ${this.assetName} found matching: ${searchPart}`);
        continue;
      }
      for (const item of items) {
        await this.fileItem_delete(item, Boolean(options.force));
      }
    }
  }

  /**
   * Handles sharing of ChRIS files.
   *
   * @param options - CLI options for sharing files.
   */
  async files_share(options: CLIoptions): Promise<void> {
    const controller: FileController | null = await this.controller_ensure();
    if (!controller) {
      chiliErrLog(
        `Cannot share ${this.assetName}: no ChRIS context is available in the current directory.`
      );
      chiliExitCode_note(1);
      return;
    }
    try {
      chiliLog(`Sharing ${this.assetName} from ${controller.path_get}...`);
      if (options.force) {
        chiliLog("Force sharing enabled");
      }
      await controller.files_share(options);
    } catch (error: unknown) {
      chiliExitCode_note(1);
      if (error instanceof Error) {
        chiliErrLog(`Error sharing ${this.assetName}: ${error.message}`);
      } else {
        chiliErrLog(
          `An unknown error occurred while sharing the ${this.assetName}`
        );
      }
    }
  }

  /**
   * Sets up the Commander.js commands for file group operations.
   *
   * @param program - The Commander.js program instance.
   */
  fileGroupCommand_setup(program: Command): void {
    const fileGroupCommand: Command = program
      .command(this.assetName)
      .description(`Interact with a group of ChRIS ${this.assetName}`);

    // The list command only needs the asset name to register; a context-less
    // BaseGroupHandler is enough to build it (its actions re-resolve context).
    const listCommand: Command = new BaseGroupHandler(this.assetName).baseListCommand_create(
      async (options: CLIoptions) => {
        await this.files_list(options);
      }
    );
    // Add path argument and override action to handle it properly
    listCommand.argument('[path]', 'Optional path to list');
    listCommand.action(async (path: string | undefined, options: CLIoptions) => {
      await this.files_list(options, path);
    });
    fileGroupCommand.addCommand(listCommand);
    
    fileGroupCommand
      .command("fieldslist")
      .description(`list the ${this.assetName} resource fields`)
      .action(async () => {
        await this.files_fields();
      });

    fileGroupCommand
      .command("delete <searchable>")
      .description(
        `delete target ${this.assetName} resolved from '++' separated <searchable>, i.e. "id:77++id:33"`
      )
      .option(
        "-f, --force",
        "force sharing (do not ask for user confirmation)"
      )
      .action(async (searchable: string, options: CLIoptions) => {
        await this.files_delete(searchable, options);
      });
    
    fileGroupCommand
      .command("share")
      .description(`share a (group of) ${this.assetName}`)
      .option(
        "-f, --force",
        "force sharing (do not ask for user confirmation)"
      )
      .action(async (options: CLIoptions) => {
        // Still delegates to baseGroupHandler for now
        await this.files_share(options);
      });
  }
}

/**
 * Handles commands related to individual ChRIS files.
 */
export class FileMemberHandler {
  private baseGroupHandler: BaseGroupHandler; // Needs to be non-null for other commands
  private controller: FileController;
  assetName = "file";

  private constructor(
    controller: FileController
  ) {
    this.controller = controller;
    this.baseGroupHandler = new BaseGroupHandler(
      this.assetName,
      this.controller.chrisObject
    );
  }

  /**
   * Factory method to create a new FileMemberHandler instance.
   *
   * @param path - The path to the individual file.
   * @returns A Promise resolving to a new FileMemberHandler instance.
   */
  static async handler_create(path: string): Promise<FileMemberHandler> {
    try {
      const controller: FileController | null = await FileController.member_create(path);
      if (controller === null) {
        throw new Error(`Failed to create FileController for path: ${path}`);
      }
      return new FileMemberHandler(controller);
    } catch (error: unknown) {
      const errorMessage: string = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to initialize FileMemberHandler for path ${path}: ${errorMessage}`);
    }
  }

  /**
   * Creates a new file in ChRIS with specified content.
   *
   * @param fileIdentifier - The primary argument for the file (name or path).
   * @param options - CLI options including `--content`, `--from-file`, `--path`, `--name`.
   */
  async file_create(fileIdentifier: string | undefined, options: CLIoptions): Promise<void> {
    try {
      // files_create now throws on error
      const success: boolean = await files_create(fileIdentifier, options);
      if (success) {
        const resolvedChRISPath: string = await path_resolveChrisFs(fileIdentifier, options);
        chiliLog(`File created successfully at: ${resolvedChRISPath}`);
      }
      // If success is false, files_create would have thrown an error which is caught below.
    } catch (error: unknown) {
      // Log the error from files_create
      const message: string = error instanceof Error ? error.message : String(error);
      chiliErrLog(message);
    }
  }


  /**
   * Sets up the Commander.js commands for individual file operations.
   *
   * @param program - The Commander.js program instance.
   */
  fileMemberCommand_setup(program: Command): void {
    const fileCommand: Command = program
      .command(this.assetName)
      .description(`Interact with a single ChRIS ${this.assetName}`);
    
    const existingCommand: Command | undefined = program.commands.find(cmd => cmd.name() === this.assetName);
    const commandToUse: Command = existingCommand || fileCommand;

    commandToUse
      .command("create [fileIdentifier]")
      .description("Create a new file in ChRIS with optional content")
      .option(
        "-c, --content <text>",
        "Inline content for the new file"
      )
      .option(
        "-f, --from-file <localPath>",
        "Path to a local file to upload as content"
      )
      .option(
        "-p, --path <path>",
        "Base ChRIS directory for the file (overrides current context if relative)"
      )
      .option(
        "-n, --name <name>",
        "Explicit filename (useful when fileIdentifier is a path or omitted)"
      )
      .action(async (fileIdentifier: string | undefined, options: CLIoptions) => {
        await this.file_create(fileIdentifier, options);
      });
    
    // TODO: Add cat/view command here
    // Note: The original file_cat was present but not hooked up in setup? 
    // Wait, looking at previous file, file_cat existed but wasn't in fileMemberCommand_setup?
    // Ah, I should add it.
    
    commandToUse
        .command("cat")
        .description("View the content of the file")
        .action(async (options: CLIoptions) => {
            await this.file_cat(options);
        });

    chiliLog("FileMemberHandler commands set up successfully");
  }

    /**
     * Displays the content of the file.
     *
     * @param options - CLI options for viewing the file.
     */
    async file_cat(options: CLIoptions): Promise<void> {
      try {
        const path: string = this.controller.path_get;
        chiliLog(`Viewing file at ${path}`);
        
        const content: string | null = await files_viewContent(path);
        
        if (content !== null) {
          chiliLog(content);
        } else {
          chiliErrLog("Failed to view file content (empty or error).");
        }
      }
      catch (error: unknown) {
        const message: string = error instanceof Error ? error.message : String(error);
        chiliErrLog(`Error viewing file: ${message}`);
      }
    }
}