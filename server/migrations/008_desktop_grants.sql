CREATE TABLE IF NOT EXISTS canvas_desktop_grants (
    code_hash text PRIMARY KEY,
    challenge text NOT NULL,
    user_id text NOT NULL REFERENCES canvas_users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
