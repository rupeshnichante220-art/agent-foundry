import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createNote, fetchNotes } from './api';

export function NotesPage() {
  const client = useQueryClient();
  const [title, setTitle] = useState('');
  const notes = useQuery({ queryKey: ['notes'], queryFn: fetchNotes });
  const add = useMutation({
    mutationFn: createNote,
    onSuccess: () => {
      setTitle('');
      return client.invalidateQueries({ queryKey: ['notes'] });
    },
  });

  return (
    <main>
      <h1>Notes</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) add.mutate({ title });
        }}
      >
        <input placeholder="Note title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button type="submit">Add note</button>
      </form>
      {notes.isLoading && <p>Loading...</p>}
      {notes.error && <p role="alert">Could not load notes</p>}
      <ul>
        {notes.data?.map((n) => (
          <li key={n.id}>{n.title}</li>
        ))}
      </ul>
    </main>
  );
}
