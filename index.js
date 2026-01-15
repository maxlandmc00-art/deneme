// index.js (Botun Ana Dosyası - Sadece Otomatik Sistemler ve Olaylar)
require('dotenv').config();

// ChannelType ve PermissionsBitField eklendi
const { Client, GatewayIntentBits, Partials, EmbedBuilder, ChannelType } = require('discord.js'); 

const { 
    getAutorole, 
    getLogChannel, 
    getReactionRoles,
    getAutoReplies 
} = require('./db/db'); 
const webServer = require('./web/server'); 

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers, 
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions, 
        GatewayIntentBits.MessageContent 
    ],
    // Mesaj/Kanal/Tepki/Üye parça(partial) bilgileri otomatik sistemler için tutuldu.
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.GuildMember] 
});


// ----------------------------------------------------------------------
// --- BOT GİRİŞ VE HAZIR OLMA OLAYI ---
// ----------------------------------------------------------------------

client.on('ready', () => {
    console.log(`[BOT] Bot hazır: ${client.user.tag}`);
    // Web sunucusu sadece bot hazır olduğunda başlatılır.
    webServer.start(client); 
});

// ----------------------------------------------------------------------
// --- DİSCORD OLAYLARI (Sadece Otomatik Sistemler) ---
// ----------------------------------------------------------------------

// 1. OTOMATİK CEVAP SİSTEMİ (messageCreate olayı)
client.on('messageCreate', async message => {
    // Botun kendi mesajlarını, DM'leri veya bir sunucudan gelmeyen mesajları dikkate alma
    if (message.author.bot || !message.guild) return; 

    // Otomatik Cevap Sistemi
    try {
        const replies = await getAutoReplies(message.guild.id);
        
        if (Array.isArray(replies) && replies.length > 0) {
            const content = message.content.toLowerCase().trim();
            
            for (const reply of replies) {
                // Ayarın geçerli olup olmadığını kontrol et
                if (!reply || !reply.trigger || !reply.response) continue; 

                // Mesaj içeriği tetikleyiciyi içeriyorsa (küçük/büyük harf duyarsız)
                // Daha güvenli bir "toLowerCase()" uygulaması
                if (content.includes(reply.trigger.toLowerCase())) {
                    // Cevabı gönder ve hata olursa yakala
                    message.channel.send(reply.response).catch(err => console.error('Oto cevap gönderilemedi (Yetki Hatası?):', err.message));
                    break; // Bir eşleşme bulunduğunda döngüyü sonlandır
                }
            }
        }
    } catch (e) {
        // Veritabanı bağlantısı veya veri çekme hatası için log
        console.error('Oto cevapları çekerken/işlerken kritik hata (DB bağlantısı?):', e.message);
    }
});
// ---

// 2. OTO ROL SİSTEMİ (guildMemberAdd olayı)
client.on('guildMemberAdd', async member => {
    // Bot kullanıcısı için otomatik rol vermeyi atla
    if (member.user.bot) return;

    // Üye katıldığında otomatik rol ayarını veritabanından çek.
    const autoroleId = await getAutorole(member.guild.id).catch(e => {
        console.error('Oto rol ID çekme hatası:', e.message);
        return null; // Hata durumunda işlemi durdur
    });
    
    // Geçerli bir rol ID'si varsa ve "none" değilse devam et.
    if (autoroleId && autoroleId !== 'none') {
        try {
            const role = member.guild.roles.cache.get(autoroleId);
            // Rol mevcutsa, üyeye rolü ekle.
            if (role) {
                // Üye bot olmadığı kontrolü zaten başta yapıldı.
                await member.roles.add(role, 'Web paneli üzerinden ayarlanmış otomatik rol.').catch(err => {
                    // Genellikle botun yetkisi yetersizse bu hata oluşur
                    console.error(`Oto rol eklenirken yetki hatası: ${err.message} (Rol ID: ${autoroleId})`);
                });
            }
        } catch (error) {
            console.error(`Oto rol eklenirken hata: ${error.message}`);
        }
    }
});
// ---

// 3. LOG SİSTEMİ (messageDelete olayı - Mesaj Silme)
client.on('messageDelete', async message => {
    // Kısmi mesajları, bot mesajlarını veya sunucu dışı mesajları yoksay.
    if (message.partial || message.author?.bot || !message.guild) return;

    // Log kanalını veritabanından çek.
    const logChannelId = await getLogChannel(message.guild.id).catch(e => {
        console.error('Log kanal ID çekme hatası:', e.message);
        return null;
    });
    if (!logChannelId || logChannelId === 'none') return;

    const logChannel = message.guild.channels.cache.get(logChannelId);
    // Kanal mevcut ve metin kanalı (ChannelType.GuildText) ise devam et. (FIXED)
    if (!logChannel || logChannel.type !== ChannelType.GuildText) return; 
    
    // Embed oluştur.
    const embed = new EmbedBuilder()
        .setColor(0xF04747) // Kırmızı ton
        .setTitle('🗑️ Mesaj Silindi')
        .setAuthor({ name: message.author?.tag || 'Bilinmiyor', iconURL: message.author?.displayAvatarURL() })
        .addFields(
            // Kullanıcı ID'si için daha temiz bir gösterim
            { name: 'Kullanıcı ID', value: `\`${message.author?.id || 'N/A'}\``, inline: true }, 
            { name: 'Kanal', value: `${message.channel.toString()}`, inline: true },
            { 
                name: 'İçerik', 
                value: message.content ? 
                       message.content.substring(0, 1024) : 
                       (message.attachments.size > 0 ? `[${message.attachments.size} adet dosya]` : 'Embed veya dosya'), 
                inline: false 
            }
        )
        .setTimestamp();

    // Log mesajını gönder.
    logChannel.send({ embeds: [embed] }).catch(err => console.error('Log gönderilemedi (Yetki Hatası?):', err.message));
});
// ---

// 4. EMOJİ ROL SİSTEMİ (messageReactionAdd olayı - Rol Ekleme)
client.on('messageReactionAdd', async (reaction, user) => {
    if (user.bot) return;
    // Tepki kısmi ise (cache'te yoksa) fetch etmeye çalış.
    if (reaction.partial) { try { await reaction.fetch(); } catch (error) { return; } }
    if (reaction.message.partial) { try { await reaction.message.fetch(); } catch (error) { return; } } // Mesajı da fetch et

    const guild = reaction.message.guild;
    if (!guild) return;

    // Üyeyi getir.
    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member) return;

    const messageId = reaction.message.id;
    // Emoji key'i için ID (Custom Emoji) veya name (Standart Emoji) kullan.
    // Unicode emoji'ler için name, custom emoji'ler için ID kullanılır.
    const emojiKey = reaction.emoji.id || reaction.emoji.name; // FIXED: Daha sağlam bir kontrol
    
    // Veritabanından sunucunun emoji rol ayarlarını çek ve eşleşen ayarı bul.
    const reactionRoles = await getReactionRoles(guild.id).catch(e => {
        console.error('Tepki rolü ID çekme hatası:', e.message);
        return [];
    });
    // Kanal ID'si de eşleşmeli (Web panelde kanal ID'si kaydediliyordu)
    const setting = reactionRoles.find(r => r.messageId === messageId && r.emoji === emojiKey && r.channelId === reaction.message.channelId);

    if (setting) {
        try {
            const role = guild.roles.cache.get(setting.roleId);
            // Rol mevcutsa ve üyenin rolü yoksa ekle.
            if (role && !member.roles.cache.has(role.id)) {
                await member.roles.add(role, 'Emoji Rol Sistemi (Tepki eklendi)').catch(err => {
                     console.error('Emoji rol verilirken yetki hatası:', err.message);
                });
            }
        } catch (error) {
            console.error('Emoji rol verilirken genel hata:', error.message);
        }
        // Rol verildikten sonra tepkiyi kaldıralım mı? (Opsiyonel)
        // await reaction.users.remove(user.id).catch(e => console.error('Tepki kaldırılamadı:', e.message));
    }
});
// ---

// 5. EMOJİ ROL SİSTEMİ (messageReactionRemove olayı - Rol Kaldırma)
client.on('messageReactionRemove', async (reaction, user) => {
    if (user.bot) return;
    // Tepki kısmi ise (cache'te yoksa) fetch etmeye çalış.
    if (reaction.partial) { try { await reaction.fetch(); } catch (error) { return; } }
    if (reaction.message.partial) { try { await reaction.message.fetch(); } catch (error) { return; } } // Mesajı da fetch et

    const guild = reaction.message.guild;
    if (!guild) return;

    // Üyeyi getir.
    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member) return;

    const messageId = reaction.message.id;
    const emojiKey = reaction.emoji.id || reaction.emoji.name; // FIXED: Daha sağlam bir kontrol

    // Veritabanından sunucunun emoji rol ayarlarını çek ve eşleşen ayarı bul.
    const reactionRoles = await getReactionRoles(guild.id).catch(e => {
        console.error('Tepki rolü ID çekme hatası:', e.message);
        return [];
    });
    // Kanal ID'si de eşleşmeli (Web panelde kanal ID'si kaydediliyordu)
    const setting = reactionRoles.find(r => r.messageId === messageId && r.emoji === emojiKey && r.channelId === reaction.message.channelId);

    if (setting) {
        try {
            const role = guild.roles.cache.get(setting.roleId);
            // Rol mevcutsa ve üyenin rolü varsa kaldır.
            if (role && member.roles.cache.has(role.id)) {
                await member.roles.remove(role, 'Emoji Rol Sistemi (Tepki kaldırıldı)').catch(err => {
                    console.error('Emoji rol kaldırılırken yetki hatası:', err.message);
                });
            }
        } catch (error) {
            console.error('Emoji rol kaldırılırken genel hata:', error.message);
        }
    }
});
// ---

// Botu .env dosyasındaki BOT_TOKEN ile başlat.
client.login(process.env.BOT_TOKEN).catch(e => {
    console.error('[BOT GİRİŞ HATASI] Bot tokeni hatalı veya giriş başarısız:', e.message);
});

// Modül dışa aktarımı
module.exports = { client };