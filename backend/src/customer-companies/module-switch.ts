/**
 * The per-client module switch on a client's product screen. A product with
 * modules counts as inactive for that client once every one of its modules is
 * switched off, and becomes active again as soon as any one is switched back on
 * — derived, never stored, so it can't drift from the switches. The product
 * switch (`switchedOff`) turns it off as a whole, modules or none.
 *
 * Plain functions in their own file so `TicketsService` and
 * `CustomerCompaniesService` can share the rule without a module import.
 */
export function productOffForClient(moduleIds: string[], inactiveModuleIds: string[], switchedOff = false): boolean {
  return switchedOff || (moduleIds.length > 0 && moduleIds.every((id) => inactiveModuleIds.includes(id)));
}

/**
 * The modules a client can't use on new work: every one while the whole
 * product is switched off (`CustomerCompanyProduct.switchedOff`, which works
 * for a product with no modules too), else the ones switched off one by one —
 * kept untouched under the product switch, so switching it back on restores
 * exactly those.
 */
export function offModules(moduleIds: string[], inactiveModuleIds: string[], switchedOff: boolean): string[] {
  return switchedOff ? moduleIds : inactiveModuleIds;
}
