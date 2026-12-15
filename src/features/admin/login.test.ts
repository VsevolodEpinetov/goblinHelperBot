import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Auth from '../../admin/auth';

import { handleLogin } from './login';

const { createLoginToken, configureAuthNamespace } = vi.hoisted(() => ({
  createLoginToken: vi.fn(async (_userId: number) => 'token-abc'),
  configureAuthNamespace: vi.fn((_botId: number) => undefined),
}));

vi.mock('../../admin/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof Auth>()),
  createLoginToken,
  configureAuthNamespace,
}));

function fakeContext(input: { roles: string[]; chatType?: string }) {
  const reply = vi.fn(async (_text: string, _extra?: unknown) => undefined);
  const ctx = {
    chat: { type: input.chatType ?? 'private' },
    from: { id: 42 },
    botInfo: { id: 777 },
    state: { roles: input.roles },
    reply,
  };
  return { ctx: ctx as unknown as Parameters<typeof handleLogin>[0], reply };
}

describe('/login', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('присылает совету одноразовую ссылку в пространстве ключей своего бота', async () => {
    const { ctx, reply } = fakeContext({ roles: ['super'] });
    await handleLogin(ctx, { council: 'https://lair-admin.example' });
    expect(configureAuthNamespace).toHaveBeenCalledWith(777);
    expect(createLoginToken).toHaveBeenCalledWith(42);
    expect(reply.mock.calls[0]?.[0]).toContain('https://lair-admin.example/#enter=token-abc');
  });

  it('архивариусу даёт адрес двери за Cloudflare, совету — адрес за VPN', async () => {
    const urls = { council: 'https://lair-admin.example', archive: 'https://lair-archive.example' };
    const archivist = fakeContext({ roles: ['archivist'] });
    await handleLogin(archivist.ctx, urls);
    expect(archivist.reply.mock.calls[0]?.[0]).toContain('https://lair-archive.example/#enter=');
    const council = fakeContext({ roles: ['super', 'archivist'] });
    await handleLogin(council.ctx, urls);
    expect(council.reply.mock.calls[0]?.[0]).toContain('https://lair-admin.example/#enter=');
  });

  it('пока двери за Cloudflare нет, архивариус получает общий адрес', async () => {
    const { ctx, reply } = fakeContext({ roles: ['archivist'] });
    await handleLogin(ctx, { council: 'https://lair-admin.example' });
    expect(reply.mock.calls[0]?.[0]).toContain('https://lair-admin.example/#enter=');
  });

  it('молчит для тех, кто не в совете', async () => {
    const { ctx, reply } = fakeContext({ roles: ['admin', 'goblin'] });
    await handleLogin(ctx, { council: 'https://lair-admin.example' });
    expect(reply).not.toHaveBeenCalled();
    expect(createLoginToken).not.toHaveBeenCalled();
  });

  it('молчит в группе даже для совета — ссылка не должна светиться в чате', async () => {
    const { ctx, reply } = fakeContext({ roles: ['super'], chatType: 'supergroup' });
    await handleLogin(ctx, { council: 'https://lair-admin.example' });
    expect(reply).not.toHaveBeenCalled();
  });

  it('без ADMIN_URL говорит совету, чего не хватает, и токен не создаёт', async () => {
    const { ctx, reply } = fakeContext({ roles: ['super'] });
    await handleLogin(ctx, { council: undefined });
    expect(createLoginToken).not.toHaveBeenCalled();
    expect(reply.mock.calls[0]?.[0]).toContain('ADMIN_URL');
  });
});
