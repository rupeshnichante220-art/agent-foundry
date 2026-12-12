export type Note = { id: number; title: string; body: string; createdAt: string };

export async function fetchNotes(): Promise<Note[]> {
  const r = await fetch('/api/notes');
  if (!r.ok) throw new Error(`notes request failed (${r.status})`);
  return r.json();
}

export async function createNote(input: { title: string; body?: string }): Promise<Note> {
  const r = await fetch('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  if (!r.ok) throw new Error(`could not save the note (${r.status})`);
  return r.json();
}
