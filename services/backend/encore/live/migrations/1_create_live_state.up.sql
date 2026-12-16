CREATE TABLE live_state (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    version BIGINT NOT NULL CHECK (version >= 0),
    state JSONB NOT NULL
);

INSERT INTO live_state (id, version, state)
VALUES (1, 0, '{}'::jsonb);