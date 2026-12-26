import type { IpcMainInvokeEvent, WebContents } from 'electron';
export function sameDocument(candidate: string, trusted: string): boolean;
export function isTrustedSender(event: IpcMainInvokeEvent, contents: WebContents | undefined, trustedUrl: string): boolean;
export function isInside(folder: string, target: string): boolean;
export function validId(value: unknown): boolean;
export function safePayload(args: unknown[]): boolean;
