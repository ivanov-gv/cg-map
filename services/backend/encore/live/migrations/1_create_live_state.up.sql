CREATE TABLE live_state (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    version BIGINT NOT NULL CHECK (version >= 0),
    state JSONB NOT NULL,
    last_home_report_at TIMESTAMPTZ,
    last_own_check_at TIMESTAMPTZ
);

INSERT INTO live_state (id, version, state)
VALUES (1, 0, '{}'::jsonb);