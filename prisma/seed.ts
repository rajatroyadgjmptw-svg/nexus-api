import { Prisma, PrismaClient } from '@prisma/client';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { put } from '@vercel/blob';
import * as argon2 from 'argon2';
import * as sharp from 'sharp';

const prisma = new PrismaClient();

const DEMO_PASSWORD = 'Nexus@12345';
const CDN_BASE = (process.env.CDN_BASE_URL ?? 'http://localhost:9000/nexus-media').replace(/\/+$/, '');
const now = Date.now();
const hoursAgo = (hours: number) => new Date(now - hours * 60 * 60 * 1000);
const hoursFromNow = (hours: number) => new Date(now + hours * 60 * 60 * 1000);

type SeedImage = {
  width: number;
  height: number;
  label: string;
  sub: string;
  from: string;
  to: string;
};

const SEED_IMAGES: Record<string, SeedImage> = {
  'seed/elena-berlin-1.jpg': {
    width: 1080,
    height: 1350,
    label: 'BERLIN',
    sub: 'golden hour / 35mm',
    from: '#f59e0b',
    to: '#4c1d95',
  },
  'seed/elena-berlin-2.jpg': {
    width: 1080,
    height: 1350,
    label: 'KREUZBERG',
    sub: 'dusk / 35mm',
    from: '#0ea5e9',
    to: '#111827',
  },
  'seed/aiko-tokyo.jpg': {
    width: 1080,
    height: 1920,
    label: 'TOKYO',
    sub: 'motion study 04',
    from: '#ec4899',
    to: '#0f172a',
  },
  'seed/elena-story.jpg': {
    width: 1080,
    height: 1920,
    label: 'MORNING',
    sub: 'light through glass',
    from: '#fde68a',
    to: '#fb7185',
  },
  'seed/aiko-story.jpg': {
    width: 1080,
    height: 1920,
    label: 'SOUND CHECK',
    sub: 'studio / 09',
    from: '#22d3ee',
    to: '#4c1d95',
  },
  'seed/nexus-expired-story.jpg': {
    width: 1080,
    height: 1920,
    label: 'ARCHIVE',
    sub: 'expired story',
    from: '#64748b',
    to: '#111827',
  },
  'seed/aiko-type.jpg': {
    width: 1080,
    height: 1080,
    label: 'TYPE 03',
    sub: 'form / counter / rhythm',
    from: '#a78bfa',
    to: '#f97316',
  },
};

const seedAssetUrls = new Map<string, string>();
const mediaUrl = (path: string) => seedAssetUrls.get(path) ?? `${CDN_BASE}/${path}`;

function seedSvg({ width, height, label, sub, from, to }: SeedImage): string {
  const titleSize = Math.round(width * 0.11);
  const subSize = Math.round(width * 0.034);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <linearGradient id="base" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${from}" />
        <stop offset="55%" stop-color="#0f172a" stop-opacity="0.62" />
        <stop offset="100%" stop-color="${to}" />
      </linearGradient>
      <radialGradient id="glow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.32" />
        <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
      </radialGradient>
      <pattern id="grid" width="72" height="72" patternUnits="userSpaceOnUse">
        <path d="M72 0H0V72" fill="none" stroke="#ffffff" stroke-opacity="0.09" />
      </pattern>
    </defs>
    <rect width="100%" height="100%" fill="url(#base)" />
    <rect width="100%" height="100%" fill="url(#grid)" />
    <circle cx="${width * 0.82}" cy="${height * 0.18}" r="${width * 0.42}" fill="url(#glow)" />
    <circle cx="${width * 0.16}" cy="${height * 0.62}" r="${width * 0.2}" fill="#ffffff" fill-opacity="0.06" />
    <text x="${width * 0.08}" y="${height * 0.52}" font-family="Segoe UI, Arial, sans-serif" font-size="${titleSize}" font-weight="700" fill="#ffffff" letter-spacing="2">${label}</text>
    <text x="${width * 0.08}" y="${height * 0.58}" font-family="Segoe UI, Arial, sans-serif" font-size="${subSize}" fill="#ffffff" fill-opacity="0.78">${sub}</text>
  </svg>`;
}

async function prepareSeedImages() {
  const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
  const endpoint = process.env.S3_ENDPOINT;
  const s3 = !blobToken && endpoint
    ? new S3Client({
        region: process.env.S3_REGION ?? 'us-east-1',
        endpoint,
        credentials: {
          accessKeyId: process.env.S3_ACCESS_KEY ?? 'placeholder',
          secretAccessKey: process.env.S3_SECRET_KEY ?? 'placeholder',
        },
        forcePathStyle: true,
        maxAttempts: 1,
      })
    : null;
  const bucket = process.env.S3_BUCKET ?? 'nexus-media';

  for (const [key, spec] of Object.entries(SEED_IMAGES)) {
    const buffer = await sharp(Buffer.from(seedSvg(spec))).jpeg({ quality: 88 }).toBuffer();

    if (blobToken) {
      try {
        const { url } = await put(key, buffer, {
          access: 'public',
          token: blobToken,
          contentType: 'image/jpeg',
          addRandomSuffix: false,
          allowOverwrite: true,
          cacheControlMaxAge: 31536000,
        });
        seedAssetUrls.set(key, url);
        continue;
      } catch (error) {
        console.warn(
          `Seed media upload to Vercel Blob failed for ${key}; falling back to an inline image. ${(error as Error).message}`,
        );
      }
    } else if (s3) {
      try {
        await s3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: buffer,
            ContentType: 'image/jpeg',
            CacheControl: 'public, max-age=31536000',
          }),
        );
        seedAssetUrls.set(key, `${CDN_BASE}/${key}`);
        continue;
      } catch (error) {
        console.warn(
          `Seed media upload failed for ${key}; falling back to an inline image. ${(error as Error).message}`,
        );
      }
    }

    seedAssetUrls.set(key, `data:image/jpeg;base64,${buffer.toString('base64')}`);
  }
}


const POST_IDS = {
  welcome: 'a0000000-0000-4000-8000-000000000001',
  berlin: 'a0000000-0000-4000-8000-000000000002',
  tokyo: 'a0000000-0000-4000-8000-000000000003',
  light: 'a0000000-0000-4000-8000-000000000004',
  draft: 'a0000000-0000-4000-8000-000000000005',
  scheduled: 'a0000000-0000-4000-8000-000000000006',
  elenaStory: 'a0000000-0000-4000-8000-000000000007',
  aikoStory: 'a0000000-0000-4000-8000-000000000008',
  expiredStory: 'a0000000-0000-4000-8000-000000000009',
  typeStudy: 'a0000000-0000-4000-8000-00000000000a',
  closeFriends: 'a0000000-0000-4000-8000-00000000000b',
  creatorsGroup: 'a0000000-0000-4000-8000-00000000000c',
  photographyGroup: 'a0000000-0000-4000-8000-00000000000d',
  motionGroup: 'a0000000-0000-4000-8000-00000000000e',
  insidersGroup: 'a0000000-0000-4000-8000-00000000000f',
} as const;

const COMMENT_IDS = {
  elenaOnWelcome: 'b0000000-0000-4000-8000-000000000001',
  aikoReply: 'b0000000-0000-4000-8000-000000000002',
  nexusOnBerlin: 'b0000000-0000-4000-8000-000000000003',
  aikoOnLight: 'b0000000-0000-4000-8000-000000000004',
} as const;

const HIGHLIGHT_ID = 'c0000000-0000-4000-8000-000000000001';

const NOTIFICATION_IDS = {
  like: 'd0000000-0000-4000-8000-000000000001',
  comment: 'd0000000-0000-4000-8000-000000000002',
  follow: 'd0000000-0000-4000-8000-000000000003',
  groupRequest: 'd0000000-0000-4000-8000-000000000004',
} as const;

const GROUP_IDS = {
  creators: 'e0000000-0000-4000-8000-000000000001',
  photography: 'e0000000-0000-4000-8000-000000000002',
  motion: 'e0000000-0000-4000-8000-000000000003',
  insiders: 'e0000000-0000-4000-8000-000000000004',
} as const;

const LIST_IDS = {
  nexusClose: 'f0000000-0000-4000-8000-000000000001',
  nexusDesigners: 'f0000000-0000-4000-8000-000000000002',
  elenaClose: 'f0000000-0000-4000-8000-000000000003',
} as const;

const EVENT_IDS = {
  photoWalk: 'e1000000-0000-4000-8000-000000000001',
  critique: 'e1000000-0000-4000-8000-000000000002',
  ama: 'e1000000-0000-4000-8000-000000000003',
} as const;

const MESSAGE_IDS = {
  creatorsWelcome: 'e2000000-0000-4000-8000-000000000001',
  creatorsElena: 'e2000000-0000-4000-8000-000000000002',
  photographyPlan: 'e2000000-0000-4000-8000-000000000003',
  photographyNexus: 'e2000000-0000-4000-8000-000000000004',
  motionRender: 'e2000000-0000-4000-8000-000000000005',
} as const;

const DM_IDS = {
  conversation: 'e3000000-0000-4000-8000-000000000001',
  nexusHello: 'e3000000-0000-4000-8000-000000000002',
  elenaReply: 'e3000000-0000-4000-8000-000000000003',
} as const;

async function main() {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
    console.log('Refusing to seed demo data in production.');
    console.log('Set ALLOW_DEMO_SEED=true only if you really want demo accounts back.');
    return;
  }

  await prepareSeedImages();

  const passwordHash = await argon2.hash(DEMO_PASSWORD, { type: argon2.argon2id });

  const nexus = await prisma.user.upsert({
    where: { username: 'nexus' },
    update: {},
    create: {
      username: 'nexus',
      displayName: 'Nexus Team',
      email: 'admin@nexus.local',
      passwordHash,
      dateOfBirth: new Date('1990-01-01'),
      emailVerified: true,
      isAdmin: true,
      isVerified: true,
      bio: 'The official Nexus account. Connect. Create. Belong.',
      country: 'US',
      theme: 'dark',
      language: 'en',
    },
  });

  const elena = await prisma.user.upsert({
    where: { username: 'elena' },
    update: {},
    create: {
      username: 'elena',
      displayName: 'Elena Voss',
      email: 'elena@nexus.local',
      passwordHash,
      dateOfBirth: new Date('1996-04-18'),
      emailVerified: true,
      bio: 'Photographer. Berlin. Available for commissions.',
      country: 'DE',
      location: 'Berlin',
      website: 'https://elenavoss.example',
      socialLinks: { instagram: 'https://instagram.com/elena.example' },
      profileMode: 'PUBLIC',
    },
  });

  const marcus = await prisma.user.upsert({
    where: { username: 'marcus' },
    update: {},
    create: {
      username: 'marcus',
      displayName: 'Marcus Reed',
      email: 'marcus@nexus.local',
      passwordHash,
      dateOfBirth: new Date('1992-09-02'),
      emailVerified: true,
      bio: 'Private account. Friends only.',
      country: 'GB',
      location: 'London',
      profileMode: 'PRIVATE',
    },
  });

  const aiko = await prisma.user.upsert({
    where: { username: 'aiko' },
    update: {},
    create: {
      username: 'aiko',
      displayName: 'Aiko Tanaka',
      email: 'aiko@nexus.local',
      passwordHash,
      dateOfBirth: new Date('1999-12-11'),
      emailVerified: true,
      bio: 'Motion designer. Reels, type, and Tokyo at night.',
      country: 'JP',
      location: 'Tokyo',
      profileMode: 'CREATOR',
      isCreator: true,
    },
  });

  const edges: Array<[string, string]> = [
    [elena.id, nexus.id],
    [aiko.id, nexus.id],
    [nexus.id, elena.id],
    [elena.id, aiko.id],
    [aiko.id, elena.id],
  ];

  for (const [followerId, followingId] of edges) {
    await prisma.follow.upsert({
      where: { followerId_followingId: { followerId, followingId } },
      update: {},
      create: { followerId, followingId },
    });
  }

  // Elena wants into Marcus' private account: a pending follow request.
  await prisma.friendRequest.upsert({
    where: { senderId_receiverId: { senderId: elena.id, receiverId: marcus.id } },
    update: {},
    create: { senderId: elena.id, receiverId: marcus.id, status: 'PENDING' },
  });

  // ── Phase 4: communities, conversations, lists ───────────────────────────

  const groupDefs = [
    {
      key: 'creators' as const,
      id: GROUP_IDS.creators,
      slug: 'nexus-creators',
      name: 'Nexus Creators',
      description: 'A public community for creators building on Nexus.',
      type: 'PUBLIC' as const,
      ownerId: nexus.id,
      rules: 'Be kind. Credit your sources. No spam.',
      members: [
        [nexus.id, 'OWNER'],
        [elena.id, 'MODERATOR'],
        [aiko.id, 'MEMBER'],
      ] as Array<[string, 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER']>,
    },
    {
      key: 'photography' as const,
      id: GROUP_IDS.photography,
      slug: 'berlin-street-photography',
      name: 'Berlin Street Photography',
      description: 'Weekly walks, honest critique and the best light in Berlin.',
      type: 'PUBLIC' as const,
      ownerId: elena.id,
      rules: 'Respect people you photograph. Ask before close-ups. Share settings.',
      members: [
        [elena.id, 'OWNER'],
        [nexus.id, 'MEMBER'],
        [aiko.id, 'MEMBER'],
      ] as Array<[string, 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER']>,
    },
    {
      key: 'motion' as const,
      id: GROUP_IDS.motion,
      slug: 'tokyo-motion-lab',
      name: 'Tokyo Motion Lab',
      description: 'A private lab for motion designers sharing works in progress.',
      type: 'PRIVATE' as const,
      ownerId: aiko.id,
      rules: 'Work in progress only. Give feedback before asking for it.',
      members: [
        [aiko.id, 'OWNER'],
        [nexus.id, 'MEMBER'],
      ] as Array<[string, 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER']>,
    },
    {
      key: 'insiders' as const,
      id: GROUP_IDS.insiders,
      slug: 'nexus-insiders',
      name: 'Nexus Insiders',
      description: 'A fan club for early product previews, AMAs and behind-the-scenes notes.',
      type: 'FAN_CLUB' as const,
      ownerId: nexus.id,
      rules: 'No leaks. Be constructive. Members only.',
      members: [
        [nexus.id, 'OWNER'],
        [aiko.id, 'MEMBER'],
      ] as Array<[string, 'OWNER' | 'ADMIN' | 'MODERATOR' | 'MEMBER']>,
    },
  ];

  const groups = {} as Record<
    (typeof groupDefs)[number]['key'],
    { id: string; slug: string; name: string }
  >;
  const conversations = {} as Record<(typeof groupDefs)[number]['key'], { id: string }>;

  for (const def of groupDefs) {
    let group = await prisma.group.findFirst({ where: { name: def.name } });
    if (!group) {
      group = await prisma.group.create({
        data: {
          id: def.id,
          slug: def.slug,
          name: def.name,
          description: def.description,
          type: def.type,
          ownerId: def.ownerId,
          rules: def.rules,
        },
      });
    }

    for (const [userId, role] of def.members) {
      await prisma.groupMember.upsert({
        where: { groupId_userId: { groupId: group.id, userId } },
        update: { role },
        create: { groupId: group.id, userId, role },
      });
    }

    let conversation = await prisma.conversation.findFirst({ where: { groupId: group.id } });
    if (!conversation) {
      conversation = await prisma.conversation.create({
        data: {
          type: 'GROUP',
          name: def.name,
          groupId: group.id,
          createdById: def.ownerId,
        },
      });
    }

    groups[def.key] = group;
    conversations[def.key] = conversation;
  }

  const listDefs = [
    {
      id: LIST_IDS.nexusClose,
      ownerId: nexus.id,
      name: 'Close friends',
      description: 'People who see the unfinished work first.',
      isCloseFriends: true,
      memberIds: [elena.id],
    },
    {
      id: LIST_IDS.nexusDesigners,
      ownerId: nexus.id,
      name: 'Designers',
      description: 'Motion and type people worth following.',
      isCloseFriends: false,
      memberIds: [aiko.id],
    },
    {
      id: LIST_IDS.elenaClose,
      ownerId: elena.id,
      name: 'Close friends',
      description: 'The people I trust with drafts.',
      isCloseFriends: true,
      memberIds: [nexus.id],
    },
  ];

  for (const def of listDefs) {
    const list = await prisma.userList.upsert({
      where: { ownerId_name: { ownerId: def.ownerId, name: def.name } },
      update: {
        description: def.description,
        isCloseFriends: def.isCloseFriends,
      },
      create: {
        id: def.id,
        ownerId: def.ownerId,
        name: def.name,
        description: def.description,
        isCloseFriends: def.isCloseFriends,
      },
    });

    await prisma.userListMember.deleteMany({ where: { listId: list.id } });
    if (def.memberIds.length > 0) {
      await prisma.userListMember.createMany({
        data: def.memberIds.map((userId) => ({ listId: list.id, userId })),
        skipDuplicates: true,
      });
    }
    await prisma.userList.update({
      where: { id: list.id },
      data: { memberCount: def.memberIds.length },
    });
  }

  // Pending join requests demonstrate the private/fan-club approval flow.
  await prisma.groupJoinRequest.upsert({
    where: { groupId_userId: { groupId: groups.motion.id, userId: marcus.id } },
    update: { status: 'PENDING' },
    create: { groupId: groups.motion.id, userId: marcus.id, status: 'PENDING' },
  });
  await prisma.groupJoinRequest.upsert({
    where: { groupId_userId: { groupId: groups.insiders.id, userId: elena.id } },
    update: { status: 'PENDING' },
    create: { groupId: groups.insiders.id, userId: elena.id, status: 'PENDING' },
  });

  const groupEvents = [
    {
      id: EVENT_IDS.photoWalk,
      groupId: groups.photography.id,
      creatorId: elena.id,
      title: 'Golden hour photo walk',
      description: 'Meet at the river, walk Kreuzberg, end with a contact-sheet review.',
      startsAt: hoursFromNow(48),
      endsAt: hoursFromNow(50),
      location: 'Oberbaumbrücke, Berlin',
      isOnline: false,
      attendees: [
        [nexus.id, 'GOING'],
        [aiko.id, 'INTERESTED'],
      ] as Array<[string, 'GOING' | 'INTERESTED' | 'NOT_GOING']>,
    },
    {
      id: EVENT_IDS.critique,
      groupId: groups.motion.id,
      creatorId: aiko.id,
      title: 'Motion critique night',
      description: 'Bring one 15-second cut. We review pacing, type and sound.',
      startsAt: hoursFromNow(120),
      endsAt: hoursFromNow(122),
      location: 'Online',
      isOnline: true,
      attendees: [[nexus.id, 'GOING']] as Array<[string, 'GOING' | 'INTERESTED' | 'NOT_GOING']>,
    },
    {
      id: EVENT_IDS.ama,
      groupId: groups.creators.id,
      creatorId: nexus.id,
      title: 'Creator AMA',
      description: 'Ask the product team anything about discovery, lists and communities.',
      startsAt: hoursFromNow(72),
      endsAt: hoursFromNow(73),
      location: 'Online',
      isOnline: true,
      attendees: [[elena.id, 'GOING']] as Array<[string, 'GOING' | 'INTERESTED' | 'NOT_GOING']>,
    },
  ];

  for (const event of groupEvents) {
    await prisma.groupEvent.upsert({
      where: { id: event.id },
      update: {
        title: event.title,
        description: event.description,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        location: event.location,
        isOnline: event.isOnline,
      },
      create: {
        id: event.id,
        groupId: event.groupId,
        creatorId: event.creatorId,
        title: event.title,
        description: event.description,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        location: event.location,
        isOnline: event.isOnline,
      },
    });
    for (const [userId, status] of event.attendees) {
      await prisma.groupEventAttendee.upsert({
        where: { eventId_userId: { eventId: event.id, userId } },
        update: { status },
        create: { eventId: event.id, userId, status },
      });
    }
  }

  const groupMessages = [
    {
      id: MESSAGE_IDS.creatorsWelcome,
      group: 'creators' as const,
      senderId: nexus.id,
      content: 'Welcome to the creators group. Share what you are building this week.',
      createdAt: hoursAgo(6),
    },
    {
      id: MESSAGE_IDS.creatorsElena,
      group: 'creators' as const,
      senderId: elena.id,
      content: 'I am testing a new Berlin photo series — feedback welcome tonight.',
      createdAt: hoursAgo(5),
    },
    {
      id: MESSAGE_IDS.photographyPlan,
      group: 'photography' as const,
      senderId: elena.id,
      content: 'Saturday walk is on. Meet at 17:30, bring one lens only.',
      createdAt: hoursAgo(9),
    },
    {
      id: MESSAGE_IDS.photographyNexus,
      group: 'photography' as const,
      senderId: nexus.id,
      content: 'I will bring the 35mm and a light meter.',
      createdAt: hoursAgo(8),
    },
    {
      id: MESSAGE_IDS.motionRender,
      group: 'motion' as const,
      senderId: aiko.id,
      content: 'New type loop is rendering. I will post a cut before critique night.',
      createdAt: hoursAgo(3),
    },
  ];

  for (const message of groupMessages) {
    await prisma.message.upsert({
      where: { id: message.id },
      update: { content: message.content },
      create: {
        id: message.id,
        conversationId: conversations[message.group].id,
        senderId: message.senderId,
        content: message.content,
        type: 'TEXT',
        createdAt: message.createdAt,
      },
    });
  }

  // ── Phase 5: a seeded direct conversation ───────────────────────────────

  const directKey = [nexus.id, elena.id].sort().join(':');
  let direct = await prisma.conversation.findUnique({ where: { directKey } });
  if (!direct) {
    direct = await prisma.conversation.create({
      data: {
        id: DM_IDS.conversation,
        type: 'DIRECT',
        createdById: nexus.id,
        directKey,
        lastMessageAt: hoursAgo(2),
      },
    });
  }

  for (const userId of [nexus.id, elena.id]) {
    await prisma.conversationMember.upsert({
      where: { conversationId_userId: { conversationId: direct.id, userId } },
      update: {},
      create: {
        conversationId: direct.id,
        userId,
        lastReadAt: userId === nexus.id ? hoursAgo(3) : hoursAgo(1),
      },
    });
  }

  const directMessages = [
    {
      id: DM_IDS.nexusHello,
      senderId: nexus.id,
      content:
        'Hey Elena — the Berlin set is live. Want to pick a cover for the next drop?',
      createdAt: hoursAgo(5),
    },
    {
      id: DM_IDS.elenaReply,
      senderId: elena.id,
      content:
        'Yes! The golden-hour frame is my favourite. I’ll send two crops tonight.',
      createdAt: hoursAgo(2),
    },
  ];

  for (const message of directMessages) {
    await prisma.message.upsert({
      where: { id: message.id },
      update: { content: message.content },
      create: {
        id: message.id,
        conversationId: direct.id,
        senderId: message.senderId,
        content: message.content,
        type: 'TEXT',
        createdAt: message.createdAt,
      },
    });
  }

  const latestDirectMessage = await prisma.message.findFirst({
    where: { conversationId: direct.id, isDeleted: false },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });

  await prisma.conversation.update({
    where: { id: direct.id },
    data: { lastMessageAt: latestDirectMessage?.createdAt ?? null },
  });

  await prisma.notification.upsert({
    where: { id: NOTIFICATION_IDS.groupRequest },
    update: {},
    create: {
      id: NOTIFICATION_IDS.groupRequest,
      userId: nexus.id,
      actorId: elena.id,
      type: 'GROUP_JOIN_REQUEST',
      targetId: groups.insiders.id,
      targetType: 'GROUP',
      message: 'Nexus Insiders',
      isRead: false,
      createdAt: hoursAgo(1),
    },
  });

  // ── Phase 2: posts, stories, comments, likes, saves ──────────────────────

  const posts: Array<{
    id: string;
    authorId: string;
    type: 'TEXT' | 'PHOTO' | 'VIDEO' | 'STORY';
    caption: string;
    mediaUrls?: unknown[];
    thumbnailUrl?: string | null;
    visibility?: 'PUBLIC' | 'FOLLOWERS' | 'FRIENDS' | 'CLOSE_FRIENDS' | 'PRIVATE';
    location?: string;
    hashtags?: string[];
    groupId?: string;
    isStory?: boolean;
    storyExpiresAt?: Date;
    publishedAt: Date | null;
    isDraft?: boolean;
    isScheduled?: boolean;
    scheduledAt?: Date | null;
    durationSeconds?: number;
  }> = [
    {
      id: POST_IDS.welcome,
      authorId: nexus.id,
      type: 'TEXT',
      caption:
        'Welcome to Nexus. Profiles, privacy and creators — all in one place. Say hello below. #welcome #nexus',
      hashtags: ['welcome', 'nexus'],
      visibility: 'PUBLIC',
      publishedAt: hoursAgo(2),
    },
    {
      id: POST_IDS.berlin,
      authorId: elena.id,
      type: 'PHOTO',
      caption: 'Berlin at golden hour. Shot on 35mm. #photography #berlin',
      mediaUrls: [
        {
          url: mediaUrl('seed/elena-berlin-1.jpg'),
          type: 'image',
          width: 1080,
          height: 1350,
          alt: 'Sunset light across Berlin rooftops',
        },
        {
          url: mediaUrl('seed/elena-berlin-2.jpg'),
          type: 'image',
          width: 1080,
          height: 1350,
          alt: 'A quiet street in Kreuzberg at dusk',
        },
      ],
      thumbnailUrl: mediaUrl('seed/elena-berlin-1.jpg'),
      location: 'Berlin, Germany',
      hashtags: ['photography', 'berlin'],
      publishedAt: hoursAgo(5),
    },
    {
      id: POST_IDS.tokyo,
      authorId: aiko.id,
      type: 'PHOTO',
      caption: 'Tokyo after dark — a short motion study. #motion #tokyo',
      mediaUrls: [
        {
          url: mediaUrl('seed/aiko-tokyo.jpg'),
          type: 'image',
          width: 1080,
          height: 1920,
          alt: 'Neon reflections moving across a Tokyo street',
        },
      ],
      thumbnailUrl: mediaUrl('seed/aiko-tokyo.jpg'),
      location: 'Tokyo, Japan',
      hashtags: ['motion', 'tokyo'],
      publishedAt: hoursAgo(8),
    },
    {
      id: POST_IDS.light,
      authorId: elena.id,
      type: 'TEXT',
      caption: 'The best light is the light you almost missed.',
      visibility: 'PUBLIC',
      publishedAt: hoursAgo(26),
    },
    {
      id: POST_IDS.draft,
      authorId: nexus.id,
      type: 'TEXT',
      caption: 'Draft: what we are shipping next.',
      isDraft: true,
      publishedAt: null,
    },
    {
      id: POST_IDS.scheduled,
      authorId: nexus.id,
      type: 'TEXT',
      caption: 'Scheduled: community AMA on Friday.',
      isScheduled: true,
      scheduledAt: hoursFromNow(1),
      publishedAt: null,
    },
    {
      id: POST_IDS.elenaStory,
      authorId: elena.id,
      type: 'STORY',
      caption: 'Morning light.',
      mediaUrls: [
        {
          url: mediaUrl('seed/elena-story.jpg'),
          type: 'image',
          width: 1080,
          height: 1920,
          alt: 'Morning light through a window',
        },
      ],
      thumbnailUrl: mediaUrl('seed/elena-story.jpg'),
      visibility: 'PUBLIC',
      isStory: true,
      storyExpiresAt: hoursFromNow(20),
      publishedAt: hoursAgo(2),
    },
    {
      id: POST_IDS.aikoStory,
      authorId: aiko.id,
      type: 'STORY',
      caption: 'Sound check.',
      mediaUrls: [
        {
          url: mediaUrl('seed/aiko-story.jpg'),
          type: 'image',
          width: 1080,
          height: 1920,
          alt: 'Studio monitor pulsing with sound',
        },
      ],
      thumbnailUrl: mediaUrl('seed/aiko-story.jpg'),
      visibility: 'FOLLOWERS',
      isStory: true,
      storyExpiresAt: hoursFromNow(6),
      publishedAt: hoursAgo(4),
    },
    {
      id: POST_IDS.expiredStory,
      authorId: nexus.id,
      type: 'STORY',
      caption: 'Expired story — must not appear in the rail.',
      mediaUrls: [
        {
          url: mediaUrl('seed/nexus-expired-story.jpg'),
          type: 'image',
          width: 1080,
          height: 1920,
        },
      ],
      thumbnailUrl: mediaUrl('seed/nexus-expired-story.jpg'),
      visibility: 'PUBLIC',
      isStory: true,
      storyExpiresAt: hoursAgo(1),
      publishedAt: hoursAgo(25),
    },
    {
      id: POST_IDS.typeStudy,
      authorId: aiko.id,
      type: 'PHOTO',
      caption: 'Type experiments, 03. #design #typography',
      mediaUrls: [
        {
          url: mediaUrl('seed/aiko-type.jpg'),
          type: 'image',
          width: 1080,
          height: 1080,
          alt: 'Bold typographic composition',
        },
      ],
      thumbnailUrl: mediaUrl('seed/aiko-type.jpg'),
      hashtags: ['design', 'typography'],
      publishedAt: hoursAgo(12),
    },
    {
      id: POST_IDS.closeFriends,
      authorId: nexus.id,
      type: 'TEXT',
      caption:
        'Close friends only: a first look at the new explore ranking before it ships. #behindthescenes',
      visibility: 'CLOSE_FRIENDS',
      hashtags: ['behindthescenes'],
      publishedAt: hoursAgo(1),
    },
    {
      id: POST_IDS.creatorsGroup,
      authorId: nexus.id,
      type: 'TEXT',
      caption: 'Creators: what are you shipping this week? Drop a link below. #creators #buildinpublic',
      hashtags: ['creators', 'buildinpublic'],
      groupId: groups.creators.id,
      publishedAt: hoursAgo(4),
    },
    {
      id: POST_IDS.photographyGroup,
      authorId: elena.id,
      type: 'PHOTO',
      caption: 'From last week’s walk — the light did most of the work. #photography #berlin',
      mediaUrls: [
        {
          url: mediaUrl('seed/elena-berlin-1.jpg'),
          type: 'image',
          width: 1080,
          height: 1350,
          alt: 'Sunset light across Berlin rooftops',
        },
      ],
      thumbnailUrl: mediaUrl('seed/elena-berlin-1.jpg'),
      hashtags: ['photography', 'berlin'],
      groupId: groups.photography.id,
      publishedAt: hoursAgo(10),
    },
    {
      id: POST_IDS.motionGroup,
      authorId: aiko.id,
      type: 'PHOTO',
      caption: 'Type loop study 04. Pacing is still off — critique night will fix it. #motion #design',
      mediaUrls: [
        {
          url: mediaUrl('seed/aiko-type.jpg'),
          type: 'image',
          width: 1080,
          height: 1080,
          alt: 'Bold typographic composition',
        },
      ],
      thumbnailUrl: mediaUrl('seed/aiko-type.jpg'),
      hashtags: ['motion', 'design'],
      groupId: groups.motion.id,
      publishedAt: hoursAgo(7),
    },
    {
      id: POST_IDS.insidersGroup,
      authorId: nexus.id,
      type: 'TEXT',
      caption: 'Early preview: custom lists and close-friends visibility land this week. Questions?',
      groupId: groups.insiders.id,
      publishedAt: hoursAgo(2),
    },
  ];

  for (const post of posts) {
    await prisma.post.upsert({
      where: { id: post.id },
      update: post.isScheduled
        ? { scheduledAt: post.scheduledAt, publishedAt: null, isScheduled: true, isDraft: false }
        : post.isStory
          ? { storyExpiresAt: post.storyExpiresAt }
          : post.groupId
            ? { groupId: post.groupId }
            : {},
      create: {
        id: post.id,
        authorId: post.authorId,
        type: post.type,
        caption: post.caption,
        mediaUrls: (post.mediaUrls ?? []) as unknown as Prisma.InputJsonValue,
        thumbnailUrl: post.thumbnailUrl ?? null,
        visibility: post.visibility ?? 'PUBLIC',
        location: post.location ?? null,
        hashtags: (post.hashtags ?? []) as unknown as Prisma.InputJsonValue,
        groupId: post.groupId ?? null,
        isStory: post.isStory ?? false,
        storyExpiresAt: post.storyExpiresAt ?? null,
        isDraft: post.isDraft ?? false,
        isScheduled: post.isScheduled ?? false,
        scheduledAt: post.scheduledAt ?? null,
        publishedAt: post.publishedAt,
        durationSeconds: post.durationSeconds ?? null,
      },
    });
  }

  const comments = [
    {
      id: COMMENT_IDS.elenaOnWelcome,
      postId: POST_IDS.welcome,
      authorId: elena.id,
      content: 'Glad to be here. The profile controls are excellent.',
    },
    {
      id: COMMENT_IDS.aikoReply,
      postId: POST_IDS.welcome,
      authorId: aiko.id,
      parentId: COMMENT_IDS.elenaOnWelcome,
      content: 'Seconded — creator mode is a nice touch.',
    },
    {
      id: COMMENT_IDS.nexusOnBerlin,
      postId: POST_IDS.berlin,
      authorId: nexus.id,
      content: 'That second frame is unreal.',
    },
    {
      id: COMMENT_IDS.aikoOnLight,
      postId: POST_IDS.light,
      authorId: aiko.id,
      content: 'Berlin light never misses.',
    },
  ];

  for (const comment of comments) {
    await prisma.comment.upsert({
      where: { id: comment.id },
      update: {},
      create: comment,
    });
  }

  const likes: Array<[string, string, 'POST' | 'STORY']> = [
    [elena.id, POST_IDS.welcome, 'POST'],
    [aiko.id, POST_IDS.welcome, 'POST'],
    [nexus.id, POST_IDS.berlin, 'POST'],
    [aiko.id, POST_IDS.berlin, 'POST'],
    [nexus.id, POST_IDS.tokyo, 'POST'],
    [elena.id, POST_IDS.typeStudy, 'POST'],
    [nexus.id, POST_IDS.elenaStory, 'STORY'],
  ];

  for (const [userId, targetId, targetType] of likes) {
    await prisma.like.upsert({
      where: { userId_targetId_targetType: { userId, targetId, targetType } },
      update: {},
      create: { userId, targetId, targetType },
    });
  }

  await prisma.save.upsert({
    where: { userId_postId: { userId: nexus.id, postId: POST_IDS.berlin } },
    update: {},
    create: { userId: nexus.id, postId: POST_IDS.berlin },
  });

  await prisma.storyView.upsert({
    where: { postId_userId: { postId: POST_IDS.aikoStory, userId: nexus.id } },
    update: {},
    create: { postId: POST_IDS.aikoStory, userId: nexus.id },
  });

  await prisma.storyHighlight.upsert({
    where: { id: HIGHLIGHT_ID },
    update: {
      title: 'Berlin',
      storyIds: [POST_IDS.elenaStory] as unknown as Prisma.InputJsonValue,
    },
    create: {
      id: HIGHLIGHT_ID,
      userId: elena.id,
      title: 'Berlin',
      coverUrl: mediaUrl('seed/elena-story.jpg'),
      storyIds: [POST_IDS.elenaStory] as unknown as Prisma.InputJsonValue,
    },
  });

  const notifications = [
    {
      id: NOTIFICATION_IDS.like,
      userId: nexus.id,
      actorId: elena.id,
      type: 'POST_LIKE',
      targetId: POST_IDS.welcome,
      targetType: 'POST',
      isRead: false,
      createdAt: hoursAgo(0.5),
    },
    {
      id: NOTIFICATION_IDS.comment,
      userId: nexus.id,
      actorId: elena.id,
      type: 'COMMENT',
      targetId: POST_IDS.welcome,
      targetType: 'POST',
      message: 'Glad to be here. The profile controls are excellent.',
      isRead: false,
      createdAt: hoursAgo(0.25),
    },
    {
      id: NOTIFICATION_IDS.follow,
      userId: nexus.id,
      actorId: aiko.id,
      type: 'FOLLOW',
      targetId: aiko.id,
      targetType: 'USER',
      isRead: true,
      createdAt: hoursAgo(3),
    },
  ];

  for (const notification of notifications) {
    await prisma.notification.upsert({
      where: { id: notification.id },
      update: {},
      create: notification,
    });
  }

  // ── Phase 4: search history for trending and recent suggestions ──────────

  await prisma.searchQuery.deleteMany({
    where: {
      OR: [
        { userId: null, query: { in: ['berlin photography', 'motion design', 'nexus creators'] } },
        { userId: nexus.id },
      ],
    },
  });
  await prisma.searchQuery.createMany({
    data: [
      { query: 'berlin photography', createdAt: hoursAgo(1) },
      { query: 'berlin photography', createdAt: hoursAgo(3) },
      { query: 'motion design', createdAt: hoursAgo(2) },
      { query: 'motion design', createdAt: hoursAgo(5) },
      { query: 'nexus creators', createdAt: hoursAgo(4) },
      { query: 'berlin photography', userId: nexus.id, createdAt: hoursAgo(0.5) },
      { query: 'motion design', userId: nexus.id, createdAt: hoursAgo(2.5) },
      { query: 'aiko', userId: nexus.id, createdAt: hoursAgo(6) },
    ],
  });

  // ── Recompute denormalized counters ──────────────────────────────────────

  const allPosts = await prisma.post.findMany({
    select: { id: true, isStory: true },
  });
  for (const post of allPosts) {
    const [likesCount, commentsCount, savesCount, repostsCount, viewsCount] = await Promise.all([
      prisma.like.count({
        where: { targetId: post.id, targetType: post.isStory ? 'STORY' : 'POST' },
      }),
      prisma.comment.count({ where: { postId: post.id, isDeleted: false } }),
      prisma.save.count({ where: { postId: post.id } }),
      prisma.post.count({ where: { repostOfId: post.id } }),
      prisma.storyView.count({ where: { postId: post.id } }),
    ]);
    await prisma.post.update({
      where: { id: post.id },
      data: {
        likeCount: likesCount,
        commentCount: commentsCount,
        saveCount: savesCount,
        repostCount: repostsCount,
        ...(post.isStory ? { viewCount: BigInt(viewsCount) } : {}),
      },
    });
  }

  const users = await prisma.user.findMany({ select: { id: true } });
  for (const user of users) {
    const [followers, following, friends, publishedPosts] = await Promise.all([
      prisma.follow.count({ where: { followingId: user.id } }),
      prisma.follow.count({ where: { followerId: user.id } }),
      prisma.follow.count({
        where: {
          followerId: user.id,
          following: { followers: { some: { followerId: user.id } } },
        },
      }),
      prisma.post.count({
        where: {
          authorId: user.id,
          isStory: false,
          groupId: null,
          publishedAt: { not: null },
        },
      }),
    ]);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        followerCount: followers,
        followingCount: following,
        friendCount: friends,
        postCount: publishedPosts,
      },
    });
  }

  const allGroups = await prisma.group.findMany({ select: { id: true } });
  for (const group of allGroups) {
    const [members, publishedPosts] = await Promise.all([
      prisma.groupMember.count({ where: { groupId: group.id } }),
      prisma.post.count({
        where: {
          groupId: group.id,
          isStory: false,
          isDraft: false,
          publishedAt: { not: null },
        },
      }),
    ]);
    await prisma.group.update({
      where: { id: group.id },
      data: { memberCount: members, postCount: publishedPosts },
    });
  }

  const allLists = await prisma.userList.findMany({ select: { id: true } });
  for (const list of allLists) {
    const members = await prisma.userListMember.count({ where: { listId: list.id } });
    await prisma.userList.update({
      where: { id: list.id },
      data: { memberCount: members },
    });
  }

  console.log('Seed complete.');
  console.log('Accounts (password: %s):', DEMO_PASSWORD);
  console.log('  nexus  — admin, verified');
  console.log('  elena  — public photographer');
  console.log('  marcus — private account');
  console.log('  aiko   — creator mode');
  console.log('Posts: %d, stories: %d, comments: %d, notifications: %d', posts.length, 3, comments.length, notifications.length);
  console.log('Media URLs use CDN_BASE_URL: %s', CDN_BASE);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
