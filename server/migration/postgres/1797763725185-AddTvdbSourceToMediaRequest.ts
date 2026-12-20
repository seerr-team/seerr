import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddTvdbSourceToMediaRequest1797763725185 implements MigrationInterface {
  name = 'AddTvdbSourceToMediaRequest1797763725185';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_request" ADD "overrideTvdbId" integer`
    );
    await queryRunner.query(
      `ALTER TABLE "media_request" ADD "tvdbNumbering" boolean`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_request" DROP COLUMN "tvdbNumbering"`
    );
    await queryRunner.query(
      `ALTER TABLE "media_request" DROP COLUMN "overrideTvdbId"`
    );
  }
}
