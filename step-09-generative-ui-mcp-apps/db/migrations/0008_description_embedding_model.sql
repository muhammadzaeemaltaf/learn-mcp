-- Which model made products.description_embedding, as policy_passages.embedding_model does for passages.
-- A search must never compare vectors from different models.
alter table public.products add column description_embedding_model text;
