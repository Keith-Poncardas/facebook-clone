-- Enable pg_trgm extension for GIN trigram search indexes on users and public posts
CREATE EXTENSION IF NOT EXISTS pg_trgm;
