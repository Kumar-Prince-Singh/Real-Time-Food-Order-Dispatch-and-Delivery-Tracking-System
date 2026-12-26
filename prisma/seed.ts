import { PrismaClient, UserRole } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const passwordHash = await bcrypt.hash('Password123!', 10);

  // Admin user
  await prisma.user.upsert({
    where: { email: 'admin@tomatolive.local' },
    update: {},
    create: {
      name: 'Tomato Admin',
      email: 'admin@tomatolive.local',
      passwordHash,
      role: UserRole.ADMIN,
    },
  });

  // Sample Customer
  const customerUser = await prisma.user.upsert({
    where: { email: 'customer@tomatolive.local' },
    update: {},
    create: {
      name: 'Aarav Sharma',
      email: 'customer@tomatolive.local',
      passwordHash,
      role: UserRole.CUSTOMER,
      customer: {
        create: {
          phone: '+919876543210',
          defaultLatitude: 30.7333,
          defaultLongitude: 76.7794,
        },
      },
    },
  });

  // Sample Restaurant
  const restaurantUser = await prisma.user.upsert({
    where: { email: 'restaurant@tomatolive.local' },
    update: {},
    create: {
      name: 'Spice Garden Kitchen',
      email: 'restaurant@tomatolive.local',
      passwordHash,
      role: UserRole.RESTAURANT,
      restaurant: {
        create: {
          name: 'Spice Garden Kitchen',
          address: 'Sector 17, Chandigarh',
          latitude: 30.7415,
          longitude: 76.7681,
          isOpen: true,
          avgPrepTimeMinutes: 15,
        },
      },
    },
  });

  // Sample Rider
  const riderUser = await prisma.user.upsert({
    where: { email: 'rider@tomatolive.local' },
    update: {},
    create: {
      name: 'Vikram Singh',
      email: 'rider@tomatolive.local',
      passwordHash,
      role: UserRole.RIDER,
      rider: {
        create: {
          currentLatitude: 30.7400,
          currentLongitude: 76.7700,
          isOnline: true,
          lastLocationUpdate: new Date(),
          capacity: 2,
          activeOrderCount: 0,
        },
      },
    },
  });

  console.log('Seed completed:', {
    customerUserId: customerUser.id,
    restaurantUserId: restaurantUser.id,
    riderUserId: riderUser.id,
  });
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
