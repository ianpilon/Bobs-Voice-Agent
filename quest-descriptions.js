const QUEST_DESCRIPTIONS = {
  'Get Out': {
    name: 'Get Out',
    tagline: "You're looking for a hard reset.",
    description: "You're in a situation that's no longer working, and you know it. You're ready to make a bold move — even if it means starting over somewhere completely new. The urgency to change outweighs the risk of the unknown.",
    color: '#E74C3C'
  },
  'Regain Control': {
    name: 'Regain Control',
    tagline: "You want more freedom over your time and energy.",
    description: "Work has been consuming too much of your life, and you're looking for a better balance. You're willing to trade prestige or pay for sustainability. The work itself might be fine — it's the pace and the pressure that need to change.",
    color: '#3498DB'
  },
  'Regain Alignment': {
    name: 'Regain Alignment',
    tagline: "You want your skills and experience to be truly valued.",
    description: "You have a lot to offer, but your current role doesn't let you show it. You're looking for a place where your expertise is trusted, your contributions are recognized, and you can see a clear path to grow. You want work that feels meaningful.",
    color: '#2ECC71'
  },
  'Take the Next Step': {
    name: 'Take the Next Step',
    tagline: "You're ready for growth and new challenges.",
    description: "You've hit a milestone — personal or professional — and you're ready for what's next. You're not running from something bad; you're running toward something bigger. You want more responsibility, more challenge, and more room to stretch.",
    color: '#F39C12'
  }
};

// Map internal score keys to display names
const QUEST_KEY_TO_NAME = {
  get_out: 'Get Out',
  regain_control: 'Regain Control',
  regain_alignment: 'Regain Alignment',
  take_the_next_step: 'Take the Next Step'
};

function getQuestDescription(questName) {
  return QUEST_DESCRIPTIONS[questName] || null;
}

function getQuestNameFromKey(key) {
  return QUEST_KEY_TO_NAME[key] || key;
}

module.exports = { QUEST_DESCRIPTIONS, QUEST_KEY_TO_NAME, getQuestDescription, getQuestNameFromKey };
