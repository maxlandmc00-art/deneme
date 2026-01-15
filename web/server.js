// Gerekli modülleri içeri aktarma
require('dotenv').config();
const express = require('express');
const session = require('express-session');
const passport = require('passport');

// Discord.js v14 için gerekli Strategy ve ChannelType güncel import edildi
const { Strategy } = require('@oauth-everything/passport-discord');
const path = require('path');
const { EmbedBuilder, ChannelType, PermissionsBitField } = require('discord.js'); 

// NOT: Bu DB fonksiyonlarının bulunduğu projede doğru yolda (../db/db) ve doğru isimlerde olduğundan emin olun.
const { 
    getAutorole, setAutorole,
    getLogChannel, setLogChannel, 
    getReactionRoles, setReactionRole, deleteReactionRole,
    getAutoReplies, setAutoReply, deleteAutoReply
} = require('../db/db'); 

// --- EXPRESS VE WEB SERVER AYARLARI ---
const app = express();
// Port 8080 olarak ayarlandı
const PORT = 8080; 

// BotClient referansı index.js'den gelecek.
let botClient = null; 

// EJS, Statik Dosya ve POST Verisi Ayarları
app.use(express.static(path.join(__dirname, '..', 'public'))); 
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views')); 

app.use(express.urlencoded({ extended: true })); 
app.use(express.json()); 

// Discord OAuth2 ve Oturum Ayarları
passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

// Discord'dan kullanıcı bilgisi ve sunucu listesi (guilds) isteme kapsamları
const scopes = ['identify', 'guilds']; 

passport.use(new Strategy({
    clientID: process.env.CLIENT_ID,
    clientSecret: process.env.CLIENT_SECRET, 
    callbackURL: process.env.CALLBACK_URL,
    scope: scopes
}, (accessToken, refreshToken, profile, done) => {
    process.nextTick(() => done(null, profile));
}));

app.use(session({
    secret: process.env.SESSION_SECRET, 
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 60000 * 60 * 24 }
}));
app.use(passport.initialize());
app.use(passport.session());

// Giriş Kontrolü Ara Yazılımı (Middleware)
function isAuthenticated(req, res, next) {
    if (req.isAuthenticated()) return next();
    res.redirect('/login');
}

// Botun Sunucuda Olup Olmadığını ve Yönetici Yetkisini Kontrol Eden Yardımcı Fonksiyon
async function checkGuildAccess(req, res, guildId) {
    // GÜVENLİ KONTROL: req.user.guilds'in tanımlı olduğundan emin ol
    const userGuilds = req.user.guilds || [];
    
    // YÖNETİCİ YETKİSİNİN HEM BIGINT HEM DE NUMBER DEĞERLERİ
    const ADMIN_PERMISSION_BIGINT = BigInt(PermissionsBitField.Flags.Administrator); 
    const ADMIN_PERMISSION_NUMBER = 8; 

    // Yönetici yetkisi (8) olan ve sunucusu eşleşen kullanıcıyı kontrol et
    const isManager = userGuilds.some(g => {
        if (g.id !== guildId) return false;

        const permissions = g.permissions; // Gelen yetki değeri
        
        try {
            if (typeof permissions === 'bigint' || (typeof permissions === 'string' && permissions.length > 10)) {
                // BigInt veya BigInt'i temsil eden uzun bir string ise
                return (BigInt(permissions) & ADMIN_PERMISSION_BIGINT) === ADMIN_PERMISSION_BIGINT;
            } else if (typeof permissions === 'number' || typeof permissions === 'string') {
                // Number veya Number'ı temsil eden kısa bir string ise
                const numPermissions = Number(permissions);
                return (numPermissions & ADMIN_PERMISSION_NUMBER) === ADMIN_PERMISSION_NUMBER;
            }
        } catch (e) {
            console.warn(`[WEB PANEL] checkGuildAccess yetki kontrolü hatası (Sunucu ID ${g.id}):`, e.message);
            return false;
        }
        return false;
    });
    
    if (!isManager) {
        res.status(403).render('error', { 
            user: req.user, 
            message: 'Bu sunucunun ayarlarını görme yetkiniz yok (Yönetici yetkisi gerekli).', 
            req: req 
        });
        return null;
    }
    
    if (!botClient) {
        console.error("Bot istemcisi başlatılmadı.");
        res.status(500).send("Bot istemcisi başlatılamadı.");
        return null;
    }

    const guild = await botClient.guilds.fetch(guildId).catch(e => null); 

    if (!guild) {
        // Bot sunucuda değilse, davet ekranına yönlendir
        const requiredPermissions = PermissionsBitField.Flags.Administrator; // Yönetici yetkisi ile davet
        res.status(404).render('invite', { 
            user: req.user,
            guildId: guildId,
            message: `Bu sunucuya bot eklenmemiş. Lütfen Avora Bot'u davet edin.`,
            inviteLink: `https://discord.com/oauth2/authorize?client_id=${process.env.CLIENT_ID}&scope=bot%20applications.commands&permissions=${requiredPermissions}`,
            req: req 
        });
        return null;
    }
    
    // Owner ID'nin cache'te yoksa fetch edilmesini sağla.
    if (!guild.ownerId) await guild.fetchOwner(); 
    
    return guild;
}

// ----------------------------------------------------------------------
// --- YÖNLENDİRMELER (ROUTES) ---
// ----------------------------------------------------------------------

// Ana Sayfa Rotası
app.get('/', (req, res) => {
    // Eğer kullanıcı giriş yapmışsa, onu doğrudan dashboard'a yönlendir
    if (req.isAuthenticated()) {
        return res.redirect('/dashboard');
    }
    // Giriş yapmamışsa, ana sayfayı (login ekranını) göster
    res.render('dashboard', { user: req.user, guilds: null, login: true, req: req });
});

// Discord OAuth2 Giriş Rotası
app.get('/login', passport.authenticate('discord', { scope: scopes }));

// Discord OAuth2 Geri Çağırma (Callback) Rotası
app.get('/auth/discord/callback',
    passport.authenticate('discord', { failureRedirect: '/' }),
    (req, res) => { res.redirect('/dashboard'); }
);

// ÇIKIŞ YAPMA ROTASI (FIXED: req.logout callback gerektirir)
app.get('/logout', (req, res, next) => {
    req.logout((err) => {
        if (err) { 
            console.error('Passport Logout Hatası:', err);
            return next(err); 
        }
        
        // Oturumu sonlandır
        req.session.destroy((err) => {
            if (err) {
                console.error('Session Destroy Hatası:', err);
            }
            
            // Çerezleri temizle
            res.clearCookie('connect.sid'); 
            
            // Başarılı bir şekilde çıkış yaptıktan sonra ana sayfaya (veya login'e) yönlendir
            res.redirect('/');
        });
    });
});

// Kontrol Paneli Rotası (Sunucu Seçim Ekranı)
app.get('/dashboard', isAuthenticated, (req, res) => {
    // FIX: req.user.guilds'in tanımlı olduğundan emin ol
    const userGuilds = req.user.guilds || [];
    
    // YÖNETİCİ YETKİSİNİN HEM BIGINT HEM DE NUMBER DEĞERLERİ
    const ADMIN_PERMISSION_BIGINT = BigInt(PermissionsBitField.Flags.Administrator); 
    const ADMIN_PERMISSION_NUMBER = 8; 

    // SADECE yönetici yetkisine (ADMIN) sahip olduğu sunucuları filtrele (Güvenli Number/BigInt kontrolü)
    const manageableGuilds = userGuilds.filter(g => {
        const permissions = g.permissions; // Gelen yetki değeri
        
        try {
            if (typeof permissions === 'bigint' || (typeof permissions === 'string' && permissions.length > 10)) {
                // BigInt veya BigInt'i temsil eden uzun bir string ise
                return (BigInt(permissions) & ADMIN_PERMISSION_BIGINT) === ADMIN_PERMISSION_BIGINT;
            } else if (typeof permissions === 'number' || typeof permissions === 'string') {
                // Number veya Number'ı temsil eden kısa bir string ise (Eski passport sürümleri için güvenlik)
                const numPermissions = Number(permissions);
                return (numPermissions & ADMIN_PERMISSION_NUMBER) === ADMIN_PERMISSION_NUMBER;
            }
        } catch (e) {
            // Yetki BigInt veya Number'a çevrilemezse bu sunucuyu filtre dışı bırak.
            console.warn(`[WEB PANEL] Sunucu ID ${g.id} için yetki kontrolü atlandı (Hata: ${e.message})`);
            return false;
        }
        return false;
    }); 
    
    console.log(`Web panelde gösterilen sunucu sayısı: ${manageableGuilds.length}`);
    
    res.render('dashboard', { 
        user: req.user, 
        guilds: manageableGuilds, 
        login: false, 
        req: req 
    });
});

// Sunucuya Özel Genel Bakış Rotası
app.get('/server/:guildId/dashboard', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const owner = await guild.members.fetch(guild.ownerId).catch(() => null); 
    const region = 'Bilinmiyor'; // Discord API v6'dan sonra bu veri kaldırıldı.

    res.render('server_dashboard', { 
        user: req.user, 
        guild: guild, 
        owner: owner, 
        region: region, 
        page: 'dashboard',
        req: req 
    });
});

// ----------------------------------------------------------------------
// --- OTOMATİK SİSTEMLERİN ROTALARI ---
// ----------------------------------------------------------------------

// 1. OTO ROL YÖNETİMİ
app.get('/server/:guildId/autorole', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const botMember = guild.members.cache.get(botClient.user.id);
    // Botun rolü bulunamazsa 0 kullanılır. (Defansif programlama)
    const botHighestRole = botMember ? botMember.roles.highest.position : 0; 

    const roles = guild.roles.cache
        // Botun üstünde olmayan, yönetilen olmayan ve @everyone olmayan rolleri filtrele
        .filter(role => !role.managed && role.name !== '@everyone' && role.position < botHighestRole)
        .sort((a, b) => b.position - a.position);

    const currentRoleId = await getAutorole(guildId).catch(() => null); // Hata yakalama eklendi
    
    res.render('autorole', { user: req.user, guild: guild, roles: roles, currentRoleId: currentRoleId, req: req, page: 'autorole' });
});

app.post('/server/:guildId/autorole', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const { role_id } = req.body; 
    const success = await setAutorole(guildId, role_id).catch(() => false);
    res.redirect(`/server/${guildId}/autorole?${success ? 'success' : 'error'}=true`);
});

// 2. LOG KANALI AYARI
app.get('/server/:guildId/log', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const currentChannelId = await getLogChannel(guildId).catch(() => null); // Hata yakalama eklendi
    // Sadece metin kanallarını (ChannelType.GuildText) getir (Düzeltildi)
    const channels = guild.channels.cache.filter(c => c.type === ChannelType.GuildText); 

    res.render('log_channel', { user: req.user, guild: guild, channels: channels, currentChannelId: currentChannelId, req: req, page: 'log' });
});

app.post('/server/:guildId/log', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const { channel_id } = req.body; 
    const success = await setLogChannel(guildId, channel_id).catch(() => false);
    res.redirect(`/server/${guildId}/log?${success ? 'success' : 'error'}=true`);
});

// 3. EMOJİ ROL SİSTEMİ (REACTION ROLE)
app.get('/server/:guildId/reactionrole', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const botMember = guild.members.cache.get(botClient.user.id);
    const botHighestRole = botMember ? botMember.roles.highest.position : 0;
    
    // Botun üstünde olmayan, yönetilen olmayan ve @everyone olmayan rolleri getir
    const rolesList = guild.roles.cache
        .filter(role => !role.managed && role.name !== '@everyone' && role.position < botHighestRole)
        .sort((a, b) => b.position - a.position);
        
    // Sadece metin kanallarını getir
    const channels = guild.channels.cache.filter(c => c.type === ChannelType.GuildText);
        
    const existingRoles = await getReactionRoles(guildId).catch(() => []); // Hata yakalama eklendi
    
    res.render('reaction_role', { 
        user: req.user, 
        guild: guild, 
        roles: rolesList, 
        channels: channels, // Kanal listesi eklendi
        existingRoles: existingRoles, 
        req: req, 
        page: 'reactionrole' 
    });
});

app.post('/server/:guildId/reactionrole/add', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const { channel_id, message_id, emoji, role_id } = req.body; 

    if (!channel_id || !message_id || !emoji || !role_id || role_id === 'none') {
        return res.redirect(`/server/${guildId}/reactionrole?error=true&msg=${encodeURIComponent('Tüm alanları doldurun.')}`);
    }

    try {
        const channel = guild.channels.cache.get(channel_id); // Kanalı ID ile al
        if (!channel || channel.type !== ChannelType.GuildText) {
            throw new Error('Geçersiz kanal ID\'si veya bir metin kanalı değil.');
        }

        const message = await channel.messages.fetch(message_id).catch(() => null);

        if (!message) {
             return res.redirect(`/server/${guildId}/reactionrole?error=true&msg=${encodeURIComponent("Mesaj ID'si bu kanalda bulunamadı, silinmiş veya botun o kanala erişimi/okuma yetkisi yok.")}`);
        }
        
        // Mesaja tepki ekle
        await message.react(emoji).catch(e => {
            console.error('Emojiye tepki verme hatası:', e);
            throw new Error('Emoji geçerli değil, bot bu emojiye tepki veremiyor veya yetkisi yok.');
        });
        
        const success = await setReactionRole(guildId, channel_id, message_id, emoji, role_id); // Kanal ID'sini de kaydet

        if (success) {
            res.redirect(`/server/${guildId}/reactionrole?success=true&msg=${encodeURIComponent('Tepki rolü başarıyla eklendi.')}`);
        } else {
            res.redirect(`/server/${guildId}/reactionrole?error=true&msg=${encodeURIComponent('Veritabanı hatası: Kayıt başarısız oldu.')}`);
        }

    } catch (e) {
        res.redirect(`/server/${guildId}/reactionrole?error=true&msg=${encodeURIComponent(e.message)}`);
    }
});

app.post('/server/:guildId/reactionrole/delete', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const { delete_message_id, delete_emoji } = req.body; 
    
    const success = await deleteReactionRole(guildId, delete_message_id, delete_emoji).catch(() => false);

    if (success) {
        res.redirect(`/server/${guildId}/reactionrole?success=true&msg=${encodeURIComponent('Tepki rolü başarıyla silindi.')}`);
    } else {
        res.redirect(`/server/${guildId}/reactionrole?error=true&msg=${encodeURIComponent('Silme hatası veya böyle bir kayıt bulunamadı.')}`);
    }
});

// 4. EMBED MESAJ OLUŞTURMA
app.get('/server/:guildId/embed', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const channels = guild.channels.cache.filter(c => c.type === ChannelType.GuildText); // Düzeltildi

    res.render('embed_creator', { user: req.user, guild: guild, channels: channels, req: req, page: 'embed' });
});

app.post('/server/:guildId/embed', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const { channel_id, title, description, color, footer } = req.body; 

    if (!description && !title) {
        return res.redirect(`/server/${guildId}/embed?error=true&msg=${encodeURIComponent('Başlık veya Açıklama alanı boş olamaz.')}`);
    }

    try {
        const channel = guild.channels.cache.get(channel_id);
        if (!channel || channel.type !== ChannelType.GuildText) throw new Error('Kanal bulunamadı veya bir metin kanalı değil.');

        let embedColor = 0x7289DA; 
        if (color) {
            const hexColor = color.replace('#', '');
            if (hexColor.match(/^[0-9A-F]{6}$/i)) {
                embedColor = parseInt(hexColor, 16); 
            }
        }

        const embed = new EmbedBuilder()
            .setTitle(title || null)
            .setDescription(description || null)
            .setColor(embedColor);
        
        if (footer) {
            embed.setFooter({ text: footer.substring(0, 2048) }); 
        }
        
        embed.setTimestamp();

        const botMember = guild.members.cache.get(botClient.user.id);
        // Yetki kontrolü PermissionsBitField kullanılarak güncellendi
        if (!botMember || !channel.permissionsFor(botMember).has(PermissionsBitField.Flags.SendMessages)) {
            throw new Error('Botun bu kanala mesaj gönderme yetkisi yok (SEND_MESSAGES yetkisi eksik).');
        }

        await channel.send({ embeds: [embed] });

        res.redirect(`/server/${guildId}/embed?success=true&msg=${encodeURIComponent('Embed mesajı başarıyla gönderildi.')}`);
    } catch (e) {
        console.error("Embed mesaj gönderilirken hata:", e);
        res.redirect(`/server/${guildId}/embed?error=true&msg=${encodeURIComponent(e.message)}`);
    }
});

// 5. KULLANICI YÖNETİMİ
app.get('/server/:guildId/usermanagement', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const members = await guild.members.fetch().catch(() => new Map()); 
    const memberList = Array.from(members.values())
        .filter(m => !m.user.bot) 
        .sort((a, b) => a.user.username.localeCompare(b.user.username, 'tr'));

    res.render('user_management', { 
        user: req.user, 
        guild: guild, 
        member: null, 
        memberList: memberList, 
        req: req, 
        page: 'usermanagement' 
    });
});

app.post('/server/:guildId/usermanagement/search', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const { user_identifier } = req.body; 
    
    const members = await guild.members.fetch().catch(() => new Map()); 
    const memberList = Array.from(members.values())
        .filter(m => !m.user.bot)
        .sort((a, b) => a.user.username.localeCompare(b.user.username, 'tr'));

    if (!user_identifier) {
        return res.redirect(`/server/${guildId}/usermanagement?error=true&msg=${encodeURIComponent('Lütfen bir kullanıcı seçin veya ID/mention girin.')}`);
    }

    try {
        let memberId = user_identifier.trim();
        
        // ID'yi temizleme: Mention formatlarından ID'yi çıkarma
        memberId = memberId.replace(/[<@!>]/g, ''); 
        
        // HTML select'ten gelen formatı temizleme (Adı#0000 (ID))
        const match = memberId.match(/\(([^)]+)\)$/);
        if (match && match[1]) {
             memberId = match[1]; 
        }

        const member = await guild.members.fetch(memberId).catch(() => null);

        if (!member) {
            return res.redirect(`/server/${guildId}/usermanagement?error=true&msg=${encodeURIComponent(`Kullanıcı bulunamadı: ${user_identifier}`)}`);
        }

        res.render('user_management', { user: req.user, guild: guild, member: member, memberList: memberList, req: req, page: 'usermanagement' });

    } catch (e) {
        console.error("Kullanıcı aranırken hata:", e);
        res.redirect(`/server/${guildId}/usermanagement?error=true&msg=${encodeURIComponent('Arama işlemi başarısız oldu.')}`);
    }
});


app.post('/server/:guildId/usermanagement/action', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const { action, member_id, reason, mute_duration } = req.body; 
    const selfMember = guild.members.cache.get(botClient.user.id);
    let success = false;
    let message = 'İşlem başarıyla tamamlandı.';

    try {
        const targetMember = await guild.members.fetch(member_id).catch(() => null);
        
        if (!targetMember) throw new Error('Hedef kullanıcı bulunamadı.');
        
        // Botun rol hiyerarşisi kontrolü
        if (selfMember.roles.highest.position <= targetMember.roles.highest.position) {
            throw new Error('Bot, bu kullanıcıdan daha alt veya eşit bir role sahip olduğu için işlem yapamaz.');
        }

        const auditReason = `${req.user.username} tarafından web panel üzerinden: ${reason || 'Sebep belirtilmedi.'}`;

        switch (action) {
            case 'kick':
                // Yetki kontrolü PermissionsBitField kullanılarak güncellendi
                if (!selfMember.permissions.has(PermissionsBitField.Flags.KickMembers)) throw new Error('Botun kullanıcıyı sunucudan atma yetkisi yok (KICK_MEMBERS yetkisi eksik).');
                if (!reason || reason.trim().length < 3) throw new Error('Atma (Kick) işlemi için geçerli bir Neden belirtmek zorunludur.');
                await targetMember.kick(auditReason);
                success = true;
                message = `${targetMember.user.tag} başarıyla sunucudan atıldı.`;
                break;
            case 'ban':
                // Yetki kontrolü PermissionsBitField kullanılarak güncellendi
                if (!selfMember.permissions.has(PermissionsBitField.Flags.BanMembers)) throw new Error('Botun kullanıcıyı sunucudan yasaklama yetkisi yok (BAN_MEMBERS yetkisi eksik).');
                if (!reason || reason.trim().length < 3) throw new Error('Yasaklama (Ban) işlemi için geçerli bir Neden belirtmek zorunludur.');
                await guild.members.ban(targetMember.id, { reason: auditReason, deleteMessageSeconds: 0 }); 
                success = true;
                message = `${targetMember.user.tag} başarıyla yasaklandı.`;
                break;
            case 'mute':
                // Yetki kontrolü PermissionsBitField kullanılarak güncellendi
                if (!selfMember.permissions.has(PermissionsBitField.Flags.ModerateMembers)) throw new Error('Botun kullanıcıyı susturma (timeout) yetkisi yok (MODERATE_MEMBERS yetkisi eksik).');
                
                if (mute_duration === 'remove') {
                    // Susturmayı Kaldır
                    if (targetMember.communicationDisabledUntilTimestamp) {
                        await targetMember.timeout(null, auditReason); 
                        success = true;
                        message = `${targetMember.user.tag} susturulması başarıyla kaldırıldı.`;
                    } else {
                        message = `${targetMember.user.tag} zaten susturulmamış.`;
                        success = true; 
                    }
                } else {
                    // Susturma Uygula
                    const durationMs = parseInt(mute_duration, 10); 
                    
                    // Susturma süresi max 28 gün (2419200000 ms)
                    if (isNaN(durationMs) || durationMs <= 0 || durationMs > 2419200000) { 
                        throw new Error('Geçersiz veya çok uzun susturma süresi (Maksimum 28 gün).');
                    }
                    if (!reason || reason.trim().length < 3) throw new Error('Susturma (Mute) işlemi için geçerli bir Neden belirtmek zorunludur.');

                    await targetMember.timeout(durationMs, auditReason);
                    success = true;
                    message = `${targetMember.user.tag} başarıyla susturuldu.`;
                }
                break;
            default:
                throw new Error('Geçersiz eylem.');
        }

        res.redirect(`/server/${guildId}/usermanagement?success=true&msg=${encodeURIComponent(message)}`);

    } catch (e) {
        console.error(`Kullanıcı yönetim eyleminde hata (${action}):`, e);
        res.redirect(`/server/${guildId}/usermanagement?error=true&msg=${encodeURIComponent(e.message)}`);
    }
});

// 6. OTO CEVAP SİSTEMİ
app.get('/server/:guildId/autoreply', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const existingReplies = await getAutoReplies(guildId).catch(() => []); 
    
    res.render('auto_reply', { user: req.user, guild: guild, existingReplies: existingReplies, req: req, page: 'autoreply' });
});

app.post('/server/:guildId/autoreply/add', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const { trigger, response } = req.body; 

    if (!trigger || !response) {
        return res.redirect(`/server/${guildId}/autoreply?error=true&msg=${encodeURIComponent('Tetikleyici ve Cevap alanları boş olamaz.')}`);
    }
    
    const trimmedTrigger = trigger.trim();
    const trimmedResponse = response.trim();
    
    if (trimmedTrigger.length === 0 || trimmedResponse.length === 0) {
         return res.redirect(`/server/${guildId}/autoreply?error=true&msg=${encodeURIComponent('Tetikleyici ve Cevap geçerli metin içermelidir.')}`);
    }

    const success = await setAutoReply(guildId, trimmedTrigger, trimmedResponse).catch(() => false);

    if (success) {
        res.redirect(`/server/${guildId}/autoreply?success=true&msg=${encodeURIComponent('Oto cevap başarıyla eklendi.')}`);
    } else {
        res.redirect(`/server/${guildId}/autoreply?error=true&msg=${encodeURIComponent('Veritabanı hatası veya maksimum otomatik cevap sınırına ulaşıldı (Kontrol edin).')}`);
    }
});

app.post('/server/:guildId/autoreply/delete', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    const { trigger } = req.body; 
    
    const success = await deleteAutoReply(guildId, trigger).catch(() => false);

    if (success) {
        res.redirect(`/server/${guildId}/autoreply?success=true&msg=${encodeURIComponent('Oto cevap başarıyla silindi.')}`);
    } else {
        res.redirect(`/server/${guildId}/autoreply?error=true&msg=${encodeURIComponent('Silme hatası veya böyle bir tetikleyici bulunamadı.')}`);
    }
});


// ----------------------------------------------------------------------
// --- ÖZELLİKLER ROTALARI (Global ve Sunucu Bağımlı) ---
// ----------------------------------------------------------------------

// Sunucuya Özel Özellikler Rotası (Sol Menü için - /server/id/özellikler)
app.get('/server/:guildId/özellikler', isAuthenticated, async (req, res) => {
    const guildId = req.params.guildId;
    const guild = await checkGuildAccess(req, res, guildId);
    if (!guild) return;

    // BOT CLIENT'TAN SUNUCU SAYISINI ÇEKME
    const serverCount = botClient ? botClient.guilds.cache.size : 0;
    
    // BOT CLIENT'TAN TOPLAM ÜYE SAYISINI ÇEKME 
    let totalMembers = botClient ? botClient.guilds.cache.reduce((acc, g) => acc + (g.memberCount || 0), 0) : 0;

    // features.ejs şablonunu render et
    res.render('features', { 
        user: req.user, 
        guild: guild, 
        req: req, 
        page: 'features', 
        serverCount: serverCount, 
        totalMembers: totalMembers 
    });
});

// GLOBAL ÖZELLİKLER ROTASI (Global Navbar için - /features)
app.get('/features', isAuthenticated, (req, res) => {
    // BOT CLIENT'TAN SUNUCU SAYISINI ÇEKME
    const serverCount = botClient ? botClient.guilds.cache.size : 0;

    // BOT CLIENT'TAN TOPLAM ÜYE SAYISINI ÇEKME 
    let totalMembers = botClient ? botClient.guilds.cache.reduce((acc, g) => acc + (g.memberCount || 0), 0) : 0;
    
    // Global sayfada sol menü (navbar) gözükmeyeceği için guild null gönderilir
    res.render('features', { 
        user: req.user, 
        guild: null, 
        req: req, 
        page: 'features',
        serverCount: serverCount, 
        totalMembers: totalMembers 
    });
});

// GLOBAL ÖZELLİKLER ROTASI (Türkçe - /özellikler)
app.get('/özellikler', isAuthenticated, (req, res) => {
    res.redirect('/features'); 
});


// ----------------------------------------------------------------------
// --- DESTEK VE BİLGİ ROTALARI ---
// ----------------------------------------------------------------------

// 1. DESTEK MERKEZİ ROTASI
app.get('/support', (req, res) => { 
    res.render('support', { 
        user: req.user || null, 
        guild: null, 
        req: req, 
        page: 'support'
    });
});

app.get('/destek', (req, res) => {
    res.redirect('/support');
});

// 2. SIKÇA SORULAN SORULAR (SSS/FAQ) ROTASI
app.get('/faq', (req, res) => {
    res.render('faq', { 
        user: req.user || null, 
        guild: null, 
        req: req, 
        page: 'faq'
    });
});

app.get('/sss', (req, res) => {
    res.redirect('/faq');
});

// 3. DOKÜMANTASYON ROTASI (SSS'ye yönlendirir)
app.get('/docs', (req, res) => {
    res.redirect('/faq');
});

// 4. HATA BİLDİRİMİ ROTASI (FORM GÖSTERİMİ)
app.get('/bug-report', (req, res) => {
    res.render('bug_report', { 
        user: req.user || null, 
        guild: null, 
        req: req, 
        page: 'bug-report'
    });
});

app.get('/hata-bildirimi', (req, res) => {
    res.redirect('/bug-report');
});

// 5. HATA BİLDİRİMİ POST İŞLEMİ (DM GÖNDERME EKLENMİŞTİR)
app.post('/submit-bug', async (req, res) => {
    const { reporterName, serverID, bugTitle, bugDescription, canBeContacted } = req.body;
    
    // GÖNDERİLECEK KULLANICI ID'SI - LÜTFEN KENDİ YÖNETİCİ ID'NİZİ BURAYA YAZIN.
    const TARGET_USER_ID = '1392139504092971038'; 

    if (!botClient) {
        console.error("[HATA BİLDİRİMİ] Bot istemcisi başlatılmamış. Mesaj gönderilemedi.");
        return res.redirect('/bug-report?error=true&msg=' + encodeURIComponent('Sunucu Hatası: Bot bağlantısı yok.'));
    }

    try {
        // 1. Hedef kullanıcıyı bul
        const targetUser = await botClient.users.fetch(TARGET_USER_ID).catch(e => {
            console.error(`[HATA BİLDİRİMİ] Hedef kullanıcı (${TARGET_USER_ID}) bulunamadı veya fetch edilemedi.`, e);
            return null;
        });

        if (!targetUser) {
            return res.redirect('/bug-report?success=true&msg=' + encodeURIComponent('Hata bildirimi başarıyla gönderildi, ancak DM iletiminde bir sorun oluştu (Yönetici bulunamadı).'));
        }
        
        // Gerekli alanların kontrolü
        if (!reporterName || !bugTitle || !bugDescription) {
             return res.redirect('/bug-report?error=true&msg=' + encodeURIComponent('Tüm (*) işaretli alanları doldurmanız gerekmektedir.'));
        }

        // 2. Embed Mesajını Oluştur
        const embed = new EmbedBuilder()
            .setTitle(`🐞 Yeni Hata Bildirimi: ${bugTitle.substring(0, 256)}`) 
            .setColor(0x992D22) 
            .addFields(
                { name: '👤 Raporlayan', value: reporterName.substring(0, 256), inline: true },
                { name: '🌐 Sunucu ID', value: serverID || 'Bilinmiyor', inline: true },
                { name: '📞 İletişim İzni', value: canBeContacted === 'on' ? '✅ Evet' : '❌ Hayır', inline: true },
                { name: '📝 Detaylı Açıklama', value: bugDescription.substring(0, 1024) || 'Açıklama yok' } 
            )
            .setTimestamp()
            .setFooter({ text: 'Web Panel Hata Raporlama Sistemi' });

        // 3. Kullanıcıya DM olarak gönder
        await targetUser.send({ embeds: [embed] });
        
        console.log(`[HATA BİLDİRİMİ] ${targetUser.tag} adlı yöneticiye DM gönderildi.`);

        // Kullanıcıya başarı mesajı döndür
        res.redirect('/bug-report?success=true&msg=' + encodeURIComponent('Hata bildirimi başarıyla gönderildi. Teşekkür ederiz!'));

    } catch (e) {
        console.error("[HATA BİLDİRİMİ] DM Gönderilirken Genel Hata:", e);
        res.redirect('/bug-report?success=true&msg=' + encodeURIComponent('Hata bildirimi başarıyla gönderildi, ancak DM iletiminde bir sorun oluştu.'));
    }
});


// ----------------------------------------------------------------------
// --- WEB SUNUCUSU BAŞLATMA FONKSİYONU ---
// ----------------------------------------------------------------------

const start = (clientInstance) => {
    // index.js'den gelen clientInstance referansını kaydet
    botClient = clientInstance;
    
    app.listen(PORT, () => {
        console.log(`[WEB] Web paneli http://localhost:${PORT} adresinde çalışıyor.`);
    }).on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.error(`[WEB HATA] Port ${PORT} zaten kullanımda. Başka bir programı durdurun veya web/server.js dosyasındaki PORT'u değiştirin.`);
        } else {
            console.error('[WEB HATA]', err);
        }
    });
};

// Modülden dışarı yalnızca 'start' fonksiyonu aktarılır
module.exports = { start };