/**
 * @file The OCI API as the driver uses it: a few calls, plain answers.
 *
 * The SDK's clients sit behind this interface so the driver can be tested
 * against recorded answers (`tests/fixtures/oci/*.json`) and the SDK is
 * loaded only here. Every call pages to the end; the driver never sees a
 * page token. Only this folder may import an `oci-*` package
 * (`lint:stratus-deps`).
 *
 * @module
 */
import * as common from 'oci-common';
import * as identity from 'oci-identity';
import * as limits from 'oci-limits';
import * as core from 'oci-core';
import { Clients } from './clients.js';
import { ociResourceApi_make, type OciResourceApi } from './resourceApi.js';
import { pages_drain, type Page } from './pages.js';

/** What the SDK says about the credential's tenancy. */
export interface OciTenancyRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly homeRegionKey: string;
  readonly freeformTags: Readonly<Record<string, string>>;
  readonly definedTags: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/** What the SDK says about a compartment. */
export interface OciCompartmentRecord {
  readonly id: string;
  readonly compartmentId: string;
  readonly name: string;
  readonly description: string;
  readonly lifecycleState: string;
  readonly timeCreated: string;
  readonly freeformTags: Readonly<Record<string, string>>;
  readonly definedTags: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/** One limit value, as the Limits API lists it. */
export interface OciLimitValueRecord {
  readonly name: string;
  readonly scopeType: string;
  readonly availabilityDomain: string | null;
  readonly value: number;
}

/** A shape, as Compute lists it. */
export interface OciShapeRecord {
  readonly shape: string;
  readonly processorDescription: string;
  readonly ocpus: number | null;
  readonly memoryInGBs: number | null;
  readonly gpus: number;
  readonly isFlexible: boolean;
  readonly ocpuOptions: { readonly min: number; readonly max: number } | null;
  readonly memoryOptions: { readonly minInGBs: number; readonly maxInGBs: number; readonly minPerOcpuInGBs?: number; readonly maxPerOcpuInGBs?: number } | null;
  readonly quotaNames: ReadonlyArray<string>;
  readonly raw: unknown;
}

/** The calls the driver makes: the tenancy's facts here, its resources in `resourceApi.ts`. */
export interface OciApi extends OciResourceApi {
  /** The credential's tenancy id, user id and home region, read from the profile without a call. */
  credential_get(): { tenancyId: string; userId: string; region: string };
  tenancy_get(tenancyId: string): Promise<OciTenancyRecord>;
  userName_get(userId: string): Promise<string>;
  compartments_list(parentId: string): Promise<OciCompartmentRecord[]>;
  regionSubscriptions_list(tenancyId: string): Promise<string[]>;
  availabilityDomains_list(region: string, tenancyId: string): Promise<string[]>;
  limitServices_list(region: string, tenancyId: string): Promise<string[]>;
  limitValues_list(region: string, tenancyId: string, service: string): Promise<OciLimitValueRecord[]>;
  resourceAvailability_get(region: string, tenancyId: string, service: string, limitName: string, availabilityDomain?: string): Promise<{ used: number; available: number } | null>;
  shapes_list(region: string, tenancyId: string): Promise<OciShapeRecord[]>;
}

/** How the real API is reached. */
export interface OciApiOptions {
  /** The profile's file; the SDK's default (`~/.oci/config`) when absent. */
  readonly configFile?: string;
  /** The profile; `DEFAULT` when absent. */
  readonly profile?: string;
}

/** Tags as the SDK gives them, with absent ones as empty. */
function tags_build(freeform: Record<string, string> | undefined, defined: Record<string, Record<string, unknown>> | undefined): Pick<OciCompartmentRecord, 'freeformTags' | 'definedTags'> {
  return { freeformTags: freeform ?? {}, definedTags: defined ?? {} };
}

/** The identity calls: the tenancy, the user, compartments, region subscriptions, availability domains. */
type IdentityCalls = Pick<OciApi, 'tenancy_get' | 'userName_get' | 'compartments_list' | 'regionSubscriptions_list' | 'availabilityDomains_list'>;

/** The limits calls: services, their limits, what of a limit is used. */
type LimitCalls = Pick<OciApi, 'limitServices_list' | 'limitValues_list' | 'resourceAvailability_get'>;

/**
 * The identity calls, in the home region but for a region's availability domains.
 *
 * @param clients - The clients, one per service and region.
 * @param homeRegion - The credential's home region.
 * @returns The calls.
 */
function identityCalls_make(clients: Clients, homeRegion: string): IdentityCalls {
  return {
    async tenancy_get(tenancyId: string): Promise<OciTenancyRecord> {
      const answer: identity.responses.GetTenancyResponse = await clients.identity_get(homeRegion).getTenancy({ tenancyId });
      const tenancy: identity.models.Tenancy = answer.tenancy;
      return {
        id: tenancy.id ?? tenancyId,
        name: tenancy.name ?? '',
        description: tenancy.description ?? '',
        homeRegionKey: tenancy.homeRegionKey ?? '',
        ...tags_build(tenancy.freeformTags, tenancy.definedTags),
      };
    },
    async userName_get(userId: string): Promise<string> {
      const answer: identity.responses.GetUserResponse = await clients.identity_get(homeRegion).getUser({ userId });
      return answer.user.name;
    },
    async compartments_list(parentId: string): Promise<OciCompartmentRecord[]> {
      const client: identity.IdentityClient = clients.identity_get(homeRegion);
      const items: identity.models.Compartment[] = await pages_drain(async (page: string | undefined): Promise<Page<identity.models.Compartment>> => {
        const answer: identity.responses.ListCompartmentsResponse = await client.listCompartments({
          compartmentId: parentId,
          accessLevel: identity.requests.ListCompartmentsRequest.AccessLevel.Accessible,
          sortBy: identity.requests.ListCompartmentsRequest.SortBy.Name,
          sortOrder: identity.requests.ListCompartmentsRequest.SortOrder.Asc,
          ...(page !== undefined ? { page } : {}),
        });
        return { items: answer.items, opcNextPage: answer.opcNextPage };
      });
      return items.map((compartment: identity.models.Compartment): OciCompartmentRecord => ({
        id: compartment.id,
        compartmentId: compartment.compartmentId,
        name: compartment.name,
        description: compartment.description,
        lifecycleState: String(compartment.lifecycleState),
        timeCreated: new Date(compartment.timeCreated).toISOString(),
        ...tags_build(compartment.freeformTags, compartment.definedTags),
      }));
    },
    async regionSubscriptions_list(tenancyId: string): Promise<string[]> {
      const answer: identity.responses.ListRegionSubscriptionsResponse = await clients.identity_get(homeRegion).listRegionSubscriptions({ tenancyId });
      return answer.items
        .filter((subscription: identity.models.RegionSubscription): boolean => String(subscription.status) === 'READY')
        .map((subscription: identity.models.RegionSubscription): string => subscription.regionName)
        .sort();
    },
    async availabilityDomains_list(region: string, tenancyId: string): Promise<string[]> {
      const answer: identity.responses.ListAvailabilityDomainsResponse = await clients.identity_get(region).listAvailabilityDomains({ compartmentId: tenancyId });
      return answer.items.map((cluster: identity.models.AvailabilityDomain): string => cluster.name ?? '').filter((name: string): boolean => name !== '').sort();
    },
  };
}

/**
 * The limits calls, in the region asked.
 *
 * @param clients - The clients, one per service and region.
 * @returns The calls.
 */
function limitCalls_make(clients: Clients): LimitCalls {
  return {
    async limitServices_list(region: string, tenancyId: string): Promise<string[]> {
      const client: limits.LimitsClient = clients.limits_get(region);
      const items: limits.models.ServiceSummary[] = await pages_drain(async (page: string | undefined): Promise<Page<limits.models.ServiceSummary>> => {
        const answer: limits.responses.ListServicesResponse = await client.listServices({ compartmentId: tenancyId, ...(page !== undefined ? { page } : {}) });
        return { items: answer.items, opcNextPage: answer.opcNextPage };
      });
      return items.map((service: limits.models.ServiceSummary): string => service.name ?? '').filter((name: string): boolean => name !== '').sort();
    },
    async limitValues_list(region: string, tenancyId: string, service: string): Promise<OciLimitValueRecord[]> {
      const client: limits.LimitsClient = clients.limits_get(region);
      const items: limits.models.LimitValueSummary[] = await pages_drain(async (page: string | undefined): Promise<Page<limits.models.LimitValueSummary>> => {
        const answer: limits.responses.ListLimitValuesResponse = await client.listLimitValues({ compartmentId: tenancyId, serviceName: service, ...(page !== undefined ? { page } : {}) });
        return { items: answer.items, opcNextPage: answer.opcNextPage };
      });
      return items.map((value: limits.models.LimitValueSummary): OciLimitValueRecord => ({
        name: value.name ?? '',
        scopeType: String(value.scopeType ?? ''),
        availabilityDomain: value.availabilityDomain ?? null,
        value: value.value ?? 0,
      }));
    },
    async resourceAvailability_get(region: string, tenancyId: string, service: string, limitName: string, availabilityDomain?: string): Promise<{ used: number; available: number } | null> {
      const answer: limits.responses.GetResourceAvailabilityResponse = await clients.limits_get(region).getResourceAvailability({
        serviceName: service,
        limitName,
        compartmentId: tenancyId,
        ...(availabilityDomain !== undefined ? { availabilityDomain } : {}),
      });
      const availability: limits.models.ResourceAvailability = answer.resourceAvailability;
      if (availability.used === undefined || availability.available === undefined) return null;
      return { used: availability.used, available: availability.available };
    },
  };
}

/**
 * The shapes Compute offers in a region.
 *
 * @param clients - The clients, one per service and region.
 * @param region - The region.
 * @param tenancyId - The tenancy.
 * @returns The shapes.
 */
async function shapes_list(clients: Clients, region: string, tenancyId: string): Promise<OciShapeRecord[]> {
  const client: core.ComputeClient = clients.compute_get(region);
  const items: core.models.Shape[] = await pages_drain(async (page: string | undefined): Promise<Page<core.models.Shape>> => {
    const answer: core.responses.ListShapesResponse = await client.listShapes({ compartmentId: tenancyId, ...(page !== undefined ? { page } : {}) });
    return { items: answer.items, opcNextPage: answer.opcNextPage };
  });
  return items.map((shape: core.models.Shape): OciShapeRecord => ({
    shape: shape.shape,
    processorDescription: shape.processorDescription ?? '',
    ocpus: shape.ocpus ?? null,
    memoryInGBs: shape.memoryInGBs ?? null,
    gpus: shape.gpus ?? 0,
    isFlexible: shape.isFlexible ?? false,
    ocpuOptions: shape.ocpuOptions !== undefined ? { min: shape.ocpuOptions.min ?? 0, max: shape.ocpuOptions.max ?? 0 } : null,
    memoryOptions: shape.memoryOptions !== undefined ? { minInGBs: shape.memoryOptions.minInGBs ?? 0, maxInGBs: shape.memoryOptions.maxInGBs ?? 0, ...(shape.memoryOptions.minPerOcpuInGBs !== undefined ? { minPerOcpuInGBs: shape.memoryOptions.minPerOcpuInGBs } : {}), ...(shape.memoryOptions.maxPerOcpuInGBs !== undefined ? { maxPerOcpuInGBs: shape.memoryOptions.maxPerOcpuInGBs } : {}) } : null,
    quotaNames: shape.quotaNames ?? [],
    raw: shape,
  }));
}

/**
 * The real API over the SDK, authenticated by an API-key profile.
 *
 * @param options - The profile.
 * @returns The API.
 */
export function ociApi_make(options: OciApiOptions = {}): OciApi {
  const provider: common.ConfigFileAuthenticationDetailsProvider = new common.ConfigFileAuthenticationDetailsProvider(options.configFile, options.profile);
  const clients: Clients = new Clients(provider);
  const homeRegion: string = provider.getRegion().regionId;

  return {
    ...ociResourceApi_make(provider),
    credential_get: (): { tenancyId: string; userId: string; region: string } => ({
      tenancyId: provider.getTenantId(),
      userId: provider.getUser(),
      region: homeRegion,
    }),
    ...identityCalls_make(clients, homeRegion),
    ...limitCalls_make(clients),
    shapes_list: (region: string, tenancyId: string): Promise<OciShapeRecord[]> => shapes_list(clients, region, tenancyId),
  };
}
