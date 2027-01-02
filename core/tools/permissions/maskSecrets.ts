/**
 * The person's `mask-secrets` and `scrub-secrets` switches. Pure code cannot
 * read them, so each process says where they are: the chat page from its
 * store, Node processes from permissions.yaml. Until then both are on.
 */

let maskOn: () => boolean = () => true;
let scrubOn: () => boolean = () => true;

export function setMaskSecretsSource(source: () => boolean): void {
  maskOn = source;
}

export function setScrubSecretsSource(source: () => boolean): void {
  scrubOn = source;
}

/** On: cards, titles, approvals and the audit trail hide credential shapes. */
export function masksSecrets(): boolean {
  return maskOn();
}

/** On: files the product writes replace a known secret with a placeholder. */
export function scrubsSecrets(): boolean {
  return scrubOn();
}
