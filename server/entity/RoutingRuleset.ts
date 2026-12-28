import { DbAwareColumn, resolveDbType } from '@server/utils/DbColumnHelper';
import {
  Column,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity()
class RoutingRuleset {
  @PrimaryGeneratedColumn()
  public id: number;

  @Column()
  public name: string;

  @Column({ type: 'varchar' })
  public mediaType: 'movie' | 'tv';

  @Column({ default: false })
  public is4k: boolean;

  @Column({ type: 'text' })
  public graph: string;

  @Column({ default: true })
  public isActive: boolean;

  @DbAwareColumn({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  public createdAt: Date;

  @UpdateDateColumn({
    type: resolveDbType('datetime'),
    default: () => 'CURRENT_TIMESTAMP',
  })
  public updatedAt: Date;

  constructor(init?: Partial<RoutingRuleset>) {
    Object.assign(this, init);
  }
}

export default RoutingRuleset;
