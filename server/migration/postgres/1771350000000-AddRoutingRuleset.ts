import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRoutingRuleset1771350000000 implements MigrationInterface {
  name = 'AddRoutingRuleset1771350000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "routing_ruleset" ("id" SERIAL NOT NULL, "name" character varying NOT NULL, "mediaType" character varying NOT NULL, "is4k" boolean NOT NULL DEFAULT false, "graph" text NOT NULL, "isActive" boolean NOT NULL DEFAULT true, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_routing_ruleset_id" PRIMARY KEY ("id"))`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "routing_ruleset"`);
  }
}
