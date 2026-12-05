/**
 * @file Implements the setup for connection-related CLI commands.
 *
 * This module provides the `connectCommand_setup` function which configures
 * the `connect` and `logout` commands in the main CLI program.
 *
 * @module
 */
import { Command } from "commander";
import { connect_login } from "../commands/connect/login.js";
import { connect_logout } from "../commands/connect/logout.js";
import { login_render, logout_render } from "../views/connect.js";
import { ConnectOptions } from "@fnndsc/salsa";
import { CLIoptions } from "../utils/cli.js";
import chalk from "chalk";
import { chiliErrLog, chiliExitCode_note, chiliLog } from "../screen/output.js";

/**
 * Sets up the 'connect' and 'logout' commands for the CLI program.
 *
 * @param program - The Commander.js program instance.
 */
export function connectCommand_setup(program: Command): void {
  program
    .command("connect <url>")
    .description("Connect to a ChRIS CUBE instance")
    .option("-u, --user <user>", "username")
    .option("-p, --password <password>", "password")
    .action(async (url: string, options: CLIoptions) => {
      const user: string = (options.user as string) || 'unknown';
      const connectOptions: ConnectOptions = {
        url,
        user: (options.user as string) || '',
        password: (options.password as string) || '',
        debug: false,
      };
      
      try {
        const success: boolean = await connect_login(connectOptions);
        chiliLog(login_render(success, url, user));
      } catch (error: unknown) {
        chiliLog(login_render(false, url, user));
        const msg: string = error instanceof Error ? error.message : String(error);
        chiliErrLog(chalk.red(`Error: ${msg}`));
        chiliExitCode_note(1);
      }
    });

  program
    .command("logout")
    .description("Log out from ChRIS")
    .action(async () => {
      try {
        await connect_logout();
        chiliLog(logout_render(true));
      } catch (error: unknown) {
        chiliLog(logout_render(false));
        const msg: string = error instanceof Error ? error.message : String(error);
        chiliErrLog(chalk.red(`Error: ${msg}`));
      }
    });
}
