/**
 * @file Plugin registration logic, including admin-credentialed registration.
 *
 * @module
 */

import { ChRISPlugin, errorStack, Client, plugin_registerDirect, Result, runtimeOutput_data } from '@fnndsc/cumin';
import { AdminCredentials } from './store_import.js';

/**
 * Interface for plugin registration data.
 */
export interface PluginRegistrationData {
  name: string;
  dock_image: string;
  [key: string]: unknown;
}

/**
 * Interface for plugin registration response.
 */
export interface PluginRegistrationResponse {
  name: string;
  id?: number;
  [key: string]: unknown;
}

/**
 * Registers a new plugin with ChRIS CUBE using admin endpoint.
 *
 * This is the enhanced version that uses the admin API for registration.
 * Requires admin credentials.
 *
 * @param pluginData - The JSON payload representing the plugin's descriptor.
 * @param computeResources - Optional array of compute resource names to assign the plugin to.
 * @param adminCreds - Optional admin credentials for registration.
 * @returns A Promise resolving to the registered plugin's data, or null on failure.
 */
export async function plugin_registerWithAdmin(
  pluginData: PluginRegistrationData,
  computeResources: string[] = ['host'],
  adminCreds?: AdminCredentials
): Promise<PluginRegistrationResponse | null> {
  const chrisPlugin: ChRISPlugin = new ChRISPlugin();
  let adminToken: string | undefined;

  if (adminCreds && adminCreds.username && adminCreds.password) {
    const client: Client | null = await chrisPlugin.client_get();
    if (client) {
      const authUrl: string = client.url + 'auth-token/';
      try {
        const token: string = await Client.getAuthToken(
          authUrl,
          adminCreds.username,
          adminCreds.password
        );
        if (token) {
          adminToken = token;
        }
      } catch (e: unknown) {
        const msg: string = e instanceof Error ? e.message : String(e);
        errorStack.stack_push('warning', `Failed to get admin token: ${msg}`);
      }
    }
  }

  const result: Record<string, unknown> | null = await chrisPlugin.plugin_registerWithAdmin(
    pluginData,
    computeResources,
    adminToken
  );

  if (result) {
    runtimeOutput_data(`Plugin '${result.name}' registered successfully.\n`);
    return result as PluginRegistrationResponse;
  }

  return null;
}

/**
 * Registers a new plugin with ChRIS CUBE (legacy method, non-admin).
 *
 * This method uses the non-admin plugin endpoint which may not be available
 * in all CUBE configurations. Prefer using plugin_registerWithAdmin instead.
 *
 * @param pluginData - The JSON payload representing the plugin's descriptor.
 * @param computeResources - Optional array of compute resource names to assign the plugin to.
 * @returns A Promise resolving to the registered plugin's data, or null on failure.
 *
 * @deprecated Use plugin_registerWithAdmin instead for better compatibility.
 */
export async function plugin_register(
  pluginData: PluginRegistrationData,
  computeResources?: string[]
): Promise<PluginRegistrationResponse | null> {
  const result: Result<Record<string, unknown>> = await plugin_registerDirect(
    pluginData,
    computeResources
  );

  if (result.ok) {
    runtimeOutput_data(`Plugin '${result.value.name}' registered successfully.\n`);
    return result.value as PluginRegistrationResponse;
  }

  // Error already pushed to errorStack by cumin
  return null;
}

/**
 * Checks if a plugin already exists in CUBE and returns its data.
 *
 * @param nameOrImage - Plugin name or Docker image to search for.
 * @returns Promise resolving to plugin data if found, null otherwise.
 */
export async function plugin_checkExists(
  nameOrImage: string
): Promise<PluginRegistrationResponse | null> {
  const chrisPlugin: ChRISPlugin = new ChRISPlugin();
  const existingPlugin: Record<string, unknown> | null = await chrisPlugin.plugin_existsInCube(nameOrImage);

  if (existingPlugin) {
    return existingPlugin as PluginRegistrationResponse;
  }

  return null;
}
