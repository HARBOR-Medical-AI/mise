/**
 * @file Compute resource operations.
 * @module
 */

import { ChRISComputeResourceGroup } from '@fnndsc/cumin';

/**
 * Returns available field names for compute resources.
 */
export async function computeResourceFields_get(): Promise<string[] | null> {
  const group: ChRISComputeResourceGroup = new ChRISComputeResourceGroup();
  const result = await group.asset.resourceFields_get();
  return result ? result.fields : null;
}
