import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DropOverrideRule1771350200000 implements MigrationInterface {
  name = 'DropOverrideRule1771350200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "override_rule"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "override_rule" (
        "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        "radarrServiceId" integer,
        "sonarrServiceId" integer,
        "users" varchar,
        "genre" varchar,
        "language" varchar,
        "keywords" varchar,
        "profileId" integer,
        "rootFolder" varchar,
        "tags" varchar,
        "createdAt" datetime NOT NULL DEFAULT (datetime('now')),
        "updatedAt" datetime NOT NULL DEFAULT (datetime('now'))
      )`
    );
  }
}
