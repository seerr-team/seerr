import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRoutingRuleset1771350000000 implements MigrationInterface {
  name = 'AddRoutingRuleset1771350000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "routing_ruleset" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "name" varchar NOT NULL, "mediaType" varchar NOT NULL, "is4k" boolean NOT NULL DEFAULT (0), "graph" text NOT NULL, "isActive" boolean NOT NULL DEFAULT (1), "createdAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP), "updatedAt" datetime NOT NULL DEFAULT (CURRENT_TIMESTAMP))`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "routing_ruleset"`);
  }
}
