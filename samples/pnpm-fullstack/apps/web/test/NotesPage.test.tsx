import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotesPage } from '../src/NotesPage';

afterEach(() => vi.restoreAllMocks());

describe('NotesPage', () => {
  it('lists the notes the API returns', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify([{ id: 1, title: 'Hello', body: '', createdAt: '2026-01-01' }]), { status: 200 }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NotesPage />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Hello')).toBeTruthy();
  });
});
