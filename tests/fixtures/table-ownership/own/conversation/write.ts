db.query('INSERT INTO conversations VALUES(?) ON CONFLICT DO UPDATE SET title=excluded.title'); db.query('UPDATE OR IGNORE conversations SET title=?'); db.query('DELETE FROM conversations');
