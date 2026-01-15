// db/db.js (PREMIUM VE SCREENING ROLE KALDIRILDI, SADECE GEREKLİLER KALDI)
const { QuickDB } = require('quick.db');
const db = new QuickDB();

// --- Oto Rol Yönetimi ---
async function setAutorole(guildId, roleId) {
    try { await db.set(`autorole_${guildId}`, roleId); return true; } catch (error) { return false; }
}
async function getAutorole(guildId) {
    return await db.get(`autorole_${guildId}`);
}
// --- Log Kanalı Yönetimi ---
async function setLogChannel(guildId, channelId) {
    try { await db.set(`log_channel_${guildId}`, channelId); return true; } catch (error) { return false; }
}
async function getLogChannel(guildId) {
    return await db.get(`log_channel_${guildId}`);
}
// --- Emoji Rol Sistemi Yönetimi ---
async function getReactionRoles(guildId) {
    return await db.get(`reaction_roles_${guildId}`) || [];
}
async function setReactionRole(guildId, messageId, emoji, roleId) {
    try {
        const key = `reaction_roles_${guildId}`;
        let roles = await db.get(key) || [];
        const existingIndex = roles.findIndex(r => r.messageId === messageId && r.emoji === emoji);
        if (existingIndex > -1) {
            roles[existingIndex].roleId = roleId;
        } else {
            roles.push({ messageId, emoji, roleId });
        }
        await db.set(key, roles);
        return true;
    } catch (error) { return false; }
}
async function deleteReactionRole(guildId, messageId, emoji) {
    try {
        const key = `reaction_roles_${guildId}`;
        let roles = await db.get(key) || [];
        roles = roles.filter(r => !(r.messageId === messageId && r.emoji === emoji));
        await db.set(key, roles);
        return true;
    } catch (error) { return false; }
}

// --- OTOMATİK CEVAP YÖNETİMİ ---
async function getAutoReplies(guildId) {
    // Hata önleme için Array olarak dönülmesi sağlandı
    return await db.get(`auto_replies_${guildId}`) || [];
}
async function setAutoReply(guildId, trigger, response) {
    try {
        const key = `auto_replies_${guildId}`;
        let replies = await db.get(key) || [];
        // Gelen veri null olsa bile Array olarak kullanmaya zorla
        if (!Array.isArray(replies)) replies = []; 
        
        const existingIndex = replies.findIndex(r => r.trigger.toLowerCase() === trigger.toLowerCase());
        if (existingIndex > -1) {
            replies[existingIndex].response = response; 
        } else if (replies.length < 20) { // Limit 20
            replies.push({ trigger, response }); 
        } else {
            return false; 
        }
        await db.set(key, replies);
        return true;
    } catch (error) { return false; }
}
async function deleteAutoReply(guildId, trigger) {
    try {
        const key = `auto_replies_${guildId}`;
        let replies = await db.get(key) || [];
        if (!Array.isArray(replies)) return true; // Zaten yoksa başarı sayılır
        
        replies = replies.filter(r => r.trigger.toLowerCase() !== trigger.toLowerCase());
        await db.set(key, replies);
        return true;
    } catch (error) { return false; }
}

module.exports = {
    setAutorole, getAutorole, 
    setLogChannel, getLogChannel, 
    getReactionRoles, setReactionRole, deleteReactionRole,
    getAutoReplies, setAutoReply, deleteAutoReply, 
    db
};