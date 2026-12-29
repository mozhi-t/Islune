import { describe, expect, it } from 'vitest';
import { createPluginContext, PluginApiError } from './index';

describe('bound SDK protocol', () => {
  it('keeps storage paths relative and leaves enrollment decisions with the host', () => {
    const sent: unknown[] = [];
    const { pluginData } = createPluginContext((encoded) => {
      const { operation, payload, requestId, pluginId } = JSON.parse(encoded);
      expect(pluginId).toBeUndefined();
      sent.push([operation, payload]);
      return JSON.stringify({ apiVersion: '1.x', requestId, ok: true, data: { sync: 'pending' } });
    });
    pluginData.ensure();
    pluginData.write('a/f', 'AA==', { more: true });
    pluginData.write('a/f', 'AQ==', { writeId: 'abc' });
    expect(pluginData.requestSync().sync).toBe('pending');
    expect(sent).toEqual([
      ['pluginData.ensure', {}],
      ['pluginData.write', { path: 'a/f', base64: 'AA==', more: true }],
      ['pluginData.write', { path: 'a/f', base64: 'AQ==', writeId: 'abc' }],
      ['pluginData.requestSync', {}],
    ]);
  });
  it('submits ordered scoped transactions in a single call', () => {
    const steps = [{ operation: 'check' as const, table: 'bins', id: 'x', expectedVersion: 1 }];
    const context = createPluginContext((encoded) => {
      const req = JSON.parse(encoded);
      expect(req.operation).toBe('database.transaction');
      expect(req.payload).toEqual({ operations: steps });
      return JSON.stringify({
        apiVersion: '1.x',
        requestId: req.requestId,
        ok: true,
        data: [{ id: 'x', version: 1 }],
      });
    });
    expect(context.database.transaction(steps)[0].version).toBe(1);
  });
  it('does not put a caller-selected plugin identity on the wire', () => {
    const context = createPluginContext((encoded) => {
      const req = JSON.parse(encoded);
      expect(req.pluginId).toBeUndefined();
      expect(req.operation).toBe('storage.set');
      return JSON.stringify({ apiVersion: '1.x', requestId: req.requestId, ok: true, data: null });
    });
    context.storage.set('timer', { remaining: 12 });
  });
  it('preserves permission failures and rejects mismatched response IDs', () => {
    const denied = createPluginContext((encoded) =>
      JSON.stringify({
        apiVersion: '1.x',
        requestId: JSON.parse(encoded).requestId,
        ok: false,
        error: { code: 'PERMISSION_DENIED', message: 'Revoked' },
      }),
    );
    expect(() => denied.notifications.send('Test', 'Body')).toThrow(PluginApiError);
    const invalid = createPluginContext(() =>
      JSON.stringify({ apiVersion: '1.x', requestId: 'spoofed', ok: true }),
    );
    expect(() => invalid.storage.get('timer')).toThrow('invalid response');
  });
  it('uses the canonical exported-resource protocol for a ResourceRef', () => {
    const context = createPluginContext((encoded) => {
      const req = JSON.parse(encoded);
      expect(req.operation).toBe('resources.query');
      expect(req.payload).toEqual({
        provider: 'official.notes',
        resource: 'documents',
        action: 'read',
        where: { id: 'note-id' },
        limit: 1,
      });
      return JSON.stringify({
        apiVersion: '1.x',
        requestId: req.requestId,
        ok: true,
        data: [{ id: 'note-id', title: 'Note' }],
      });
    });
    expect(
      context.resources.get({
        pluginId: 'official.notes',
        resourceType: 'documents',
        resourceId: 'note-id',
      }),
    ).toEqual({ id: 'note-id', title: 'Note' });
  });
  it('preserves pagination and optimistic concurrency on the wire', () => {
    const sent: { operation: string; payload: unknown }[] = [];
    const context = createPluginContext((encoded) => {
      const request = JSON.parse(encoded);
      sent.push(request);
      return JSON.stringify({
        apiVersion: '1.x',
        requestId: request.requestId,
        ok: true,
        data: null,
      });
    });
    context.database.select({ table: 'items', limit: 20, offset: 40 });
    context.database.update('items', 'item-id', { title: 'Changed' }, 3);
    context.database.update('items', 'item-id', { title: 'Without version' });
    expect(sent[0].payload).toEqual({ table: 'items', limit: 20, offset: 40 });
    expect(sent[1].payload).toEqual({
      table: 'items',
      where: { id: 'item-id' },
      values: { title: 'Changed' },
      expectedVersion: 3,
    });
    expect(sent[2].payload).not.toHaveProperty('expectedVersion');
  });
});
