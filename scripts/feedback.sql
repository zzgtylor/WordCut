CREATE TABLE IF NOT EXISTS feedback (
  version TEXT NOT NULL,
  task TEXT NOT NULL,
  result TEXT NOT NULL,
  device TEXT NOT NULL,
  duration TEXT NOT NULL,
  votes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (version, task, result, device, duration)
);
