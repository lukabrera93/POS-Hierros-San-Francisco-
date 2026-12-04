# Security Specification — Hierros San Francisco

## 1. Data Invariants
1. Every document lives under `/workspaces/{workspaceId}` where `workspaceId == request.auth.uid` and `request.auth.token.email_verified == true`.
2. Every document stores an immutable `ownerUid == workspaceId == request.auth.uid`.
3. No collection allows unauthenticated access or cross-tenant reads (`list` rules explicitly validate `resource.data.ownerUid == request.auth.uid` without `get()`/`exists()` inside `list`).
4. Every string property enforces strict `.size()` upper bounds, and every list property (`items` in `Compra`, `Venta`, `Presupuesto`) is bounded (`size() >= 1 && size() <= 100 && items[0] is map`).
5. Every `createdAt` on create and `updatedAt` on create/update must equal `request.time`.
6. Terminal state locking: `Venta` (`estado == 'anulada'`), `Presupuesto` (`estado in ['rechazado', 'convertido']`), and `Caja` (`estado == 'cerrada'`) cannot be transitioned again by non-admin clients (`isAdmin()` override allowed for bootstrapped admin `lukabrera93@gmail.com` or `/admins/{uid}`).
7. Every single-document operation (`get`, `create`, `update`, `delete`) validates `isValidId(docId)` (`^[a-zA-Z0-9_\-]+$`, max 128 chars).

## 2. Dirty Dozen Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Unauthenticated read**: Anonymous/null `request.auth` attempting `get` on `/workspaces/uid1/productos/p1`.
2. **Unverified email**: `request.auth.token.email_verified == false` attempting `create` on `/workspaces/uid1/productos/p1`.
3. **Cross-tenant spoofed `ownerUid`**: `uid2` creating `/workspaces/uid1/productos/p1` with `ownerUid: 'uid1'`.
4. **Cross-tenant list scraping**: `uid2` running `list` on `/workspaces/uid1/clientes` without matching `ownerUid == uid2`.
5. **Shadow / Ghost field injection**: `uid1` creating `Producto` with extra key `isAdminOverride: true`.
6. **Oversized string DoS**: `uid1` creating `Cliente` with `nombre` > 140 chars or `notas` > 500 chars.
7. **Invalid path ID poisoning**: `uid1` writing `/workspaces/uid1/productos/bad id with spaces!` or > 128 chars.
8. **Negative stock / cost bypass**: `uid1` creating `Producto` with `stockActual: -5` or `costoVigente: -100`.
9. **Spoofed timestamp**: `uid1` creating `Venta` with client-supplied `createdAt` instead of `request.time`.
10. **Immutable field mutation**: `uid1` updating `Producto` and changing `ownerUid` or `createdAt`.
11. **Terminal state resurrection**: Non-admin attempting to update a `Caja` whose existing `estado == 'cerrada'` back to `'abierta'`.
12. **Unbounded array bomb**: `uid1` creating `Venta` with `items: []` (empty) or `items.length > 100` or `items[0]` as a string instead of a map.
