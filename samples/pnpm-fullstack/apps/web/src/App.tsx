import { Link, Route, Routes } from 'react-router';
import { NotesPage } from './NotesPage';

export function App() {
  return (
    <div>
      <nav>
        <Link to="/">Notes</Link>
      </nav>
      <Routes>
        <Route path="/" element={<NotesPage />} />
      </Routes>
    </div>
  );
}
