import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNumberingTvdbIdToMediaRequest1797793328487 implements MigrationInterface {
  name = 'AddNumberingTvdbIdToMediaRequest1797793328487';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_request" ADD "numberingTvdbId" integer`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media_request" DROP COLUMN "numberingTvdbId"`
    );
  }
}
