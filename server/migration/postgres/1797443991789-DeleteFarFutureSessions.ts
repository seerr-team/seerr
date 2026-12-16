import type { MigrationInterface, QueryRunner } from 'typeorm';

// Hand-written as migration:generate only produces schema changes
export class DeleteFarFutureSessions1797443991789 implements MigrationInterface {
  name = 'DeleteFarFutureSessions1797443991789';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "session" WHERE "expiredAt" > $1`, [
      Date.now() + 31 * 24 * 60 * 60 * 1000,
    ]);
  }

  public async down(): Promise<void> {}
}
