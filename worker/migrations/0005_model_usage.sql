-- Aggregated service counters. A row contains no session identifier or message.
CREATE TABLE IF NOT EXISTS model_usage (
    day TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    outcome TEXT NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, provider, model, outcome)
);
