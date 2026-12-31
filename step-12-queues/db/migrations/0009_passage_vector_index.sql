-- An approximate nearest-neighbour index for policy passages. At a few dozen rows per company Postgres rightly
-- ignores it; it starts to pay when one company has many thousands. The operator class must match <=>.
create index policy_passages_embedding on public.policy_passages using hnsw (embedding vector_cosine_ops);
