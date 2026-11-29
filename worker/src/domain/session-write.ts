export const holdsSessionLease = "EXISTS (SELECT 1 FROM session_write_leases WHERE session_id=? AND owner=? AND expires_at>unixepoch())";
