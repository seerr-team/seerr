import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddMediaServerItems1797638400000 implements MigrationInterface {
  name = 'AddMediaServerItems1797638400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "media" ADD "mediaServerItems" text`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "media" DROP COLUMN "mediaServerItems"`
    );
  }
}
