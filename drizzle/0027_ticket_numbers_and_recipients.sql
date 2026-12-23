DO $$
BEGIN
  ALTER TABLE "tickets" ADD COLUMN "number" integer;
  WITH numbered AS (
    SELECT "id", row_number() OVER (ORDER BY "created_at", "id") + 1000 AS "number"
    FROM "tickets"
  )
  UPDATE "tickets" SET "number" = numbered."number"
  FROM numbered WHERE "tickets"."id" = numbered."id";

  ALTER TABLE "tickets" ALTER COLUMN "number" SET NOT NULL;
  ALTER TABLE "tickets" ALTER COLUMN "number" ADD GENERATED ALWAYS AS IDENTITY
    (SEQUENCE NAME "tickets_number_seq" START WITH 1001);
  PERFORM setval(pg_get_serial_sequence('tickets', 'number'),
    coalesce((SELECT max("number") FROM "tickets"), 1000) + 1, false);
  ALTER TABLE "tickets" ADD CONSTRAINT "tickets_number_unique" UNIQUE ("number");
  ALTER TABLE "ticket_messages" ADD COLUMN "recipients" jsonb;
END $$;
