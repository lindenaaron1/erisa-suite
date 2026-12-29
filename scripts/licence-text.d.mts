export interface PackageFacts { name: string; version: string; license?: string | { type?: string }; author?: string | { name?: string } }
export function licenceNameOf(pkg: PackageFacts): string;
export function holderOf(pkg: PackageFacts): string;
export function licenceTextOf(dir: string, pkg: PackageFacts): string;
