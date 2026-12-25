CREATE TABLE IF NOT EXISTS canvas_feedback (
    id uuid PRIMARY KEY,
    user_id text NOT NULL REFERENCES canvas_users(id),
    submission_id uuid NOT NULL,
    fingerprint text NOT NULL,
    type text NOT NULL, title text NOT NULL, description text NOT NULL, contact text NOT NULL,
    version text NOT NULL, platform text NOT NULL, arch text NOT NULL,
    diagnostics jsonb,
    status text NOT NULL DEFAULT '待处理',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, submission_id)
);
CREATE INDEX IF NOT EXISTS canvas_feedback_recent ON canvas_feedback(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS canvas_feedback_attachments (
    id uuid PRIMARY KEY, feedback_id uuid NOT NULL REFERENCES canvas_feedback(id) ON DELETE CASCADE,
    position integer NOT NULL, mime text NOT NULL, content bytea, expires_at timestamptz NOT NULL,
    UNIQUE (feedback_id, position)
);
CREATE INDEX IF NOT EXISTS canvas_feedback_expiry ON canvas_feedback_attachments(expires_at) WHERE content IS NOT NULL;
