// EnhancedAccessControl role bits, copied from ensdomains/contracts-v2@07e55a0:
// contracts/src/resolver/libraries/PermissionedResolverLib.sol and
// contracts/src/registry/libraries/RegistryRolesLib.sol.
// Each role is one nybble; its admin role sits 128 bits higher.

const admin = (role: bigint) => role << 128n;

export const resolverRoles = {
  SET_ADDRESS: 1n << 0n,
  SET_TEXT: 1n << 4n,
  SET_CONTENTHASH: 1n << 8n,
  SET_ABI: 1n << 12n,
  SET_INTERFACE: 1n << 16n,
  SET_NAME: 1n << 20n,
  SET_DATA: 1n << 24n,
  LINK: 1n << 28n,
  CAN_NAME: 1n << 120n,
  UPGRADE: 1n << 124n,
} as const;

export const registryRoles = {
  REGISTRAR: 1n << 0n,
  REGISTER_RESERVED: 1n << 4n,
  SET_PARENT: 1n << 8n,
  UNREGISTER: 1n << 12n,
  RENEW: 1n << 16n,
  SET_SUBREGISTRY: 1n << 20n,
  SET_RESOLVER: 1n << 24n,
  SET_URI: 1n << 36n,
  UPGRADE: 1n << 124n,
} as const;

/** `ROLE_CAN_TRANSFER_ADMIN` exists only as an admin bit. */
export const REGISTRY_CAN_TRANSFER_ADMIN = admin(1n << 28n);

/** OR of the given roles, each with its admin bit. */
export function withAdmin(...roles: bigint[]): bigint {
  return roles.reduce((acc, r) => acc | r | admin(r), 0n);
}

export { admin as adminOf };

/** Every resolver role with admin, for the account that sets a resolver up. */
export const RESOLVER_OWNER_BITMAP = withAdmin(
  resolverRoles.SET_ADDRESS,
  resolverRoles.SET_TEXT,
  resolverRoles.SET_CONTENTHASH,
  resolverRoles.SET_ABI,
  resolverRoles.SET_INTERFACE,
  resolverRoles.SET_NAME,
  resolverRoles.SET_DATA,
  resolverRoles.LINK,
  resolverRoles.UPGRADE,
);

/** Every registry root role with admin, for the account that sets a subregistry up. */
export const REGISTRY_OWNER_BITMAP =
  withAdmin(
    registryRoles.REGISTRAR,
    registryRoles.REGISTER_RESERVED,
    registryRoles.SET_PARENT,
    registryRoles.UNREGISTER,
    registryRoles.RENEW,
    registryRoles.SET_SUBREGISTRY,
    registryRoles.SET_RESOLVER,
    registryRoles.SET_URI,
    registryRoles.UPGRADE,
  ) | REGISTRY_CAN_TRANSFER_ADMIN;

/** The roles that let an account change a name's address record or swap the resolver's code. */
export const ADDRESS_CONTROL_BITMAP = withAdmin(resolverRoles.SET_ADDRESS, resolverRoles.UPGRADE);
