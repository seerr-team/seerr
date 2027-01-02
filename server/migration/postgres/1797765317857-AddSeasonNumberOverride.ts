import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSeasonNumberOverride1797765317857 implements MigrationInterface {
  name = 'AddSeasonNumberOverride1797765317857';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "season" ADD "dispatchedSeasonNumber" integer`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "season" DROP COLUMN "dispatchedSeasonNumber"`
    );
  }
}
