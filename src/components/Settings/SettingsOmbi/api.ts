import { ombiContentType } from '@server/constants/ombi';
import axios from 'axios';
import m from './messages';

export const endpoint = '/api/v1/settings/ombi';
export type Source = File | { url: string; key: string };
export function headers(key?: string) {
  return {
    'Content-Type': ombiContentType,
    ...(key ? { 'X-Ombi-Api-Key': key } : {}),
  };
}

export function importError(error: unknown) {
  const response = axios.isAxiosError(error) ? error.response : undefined;
  const remote: Record<string, { id: string; defaultMessage: string }> = {
    address: m.address,
    access: m.access,
    incomplete: m.incomplete,
    timeout: m.timeout,
    unreachable: m.unreachable,
  };
  const errors: Record<number, { id: string; defaultMessage: string }> = {
    400: m.invalid,
    401: m.denied,
    403: m.denied,
    409: m.stale,
    413: m.size,
    422: m.invalid,
  };
  return response?.status === 502
    ? (remote[response.data?.reason] ?? m.unreachable)
    : (errors[response?.status ?? 0] ?? m.error);
}
