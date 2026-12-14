import type { StreamFrameKind, TreeScenarioId } from '../../shared/types.ts';

export interface TreeContext {
  stepIndex: number;
  resistanceCount: number;
  holdIterations: number;
  department: string;
  reason: string;
  ended: boolean;
}

export interface TreeFrame {
  kind: StreamFrameKind;
  speakerName?: string;
  text: string;
  simAdvanceSec: number;
  requiresUserAuth?: boolean;
  hangupReason?: string;
}

export interface ScriptedPhoneTree {
  id: TreeScenarioId;
  label: string;
  description: string;
  onConnected(ctx: TreeContext): TreeFrame;
  onDtmf(ctx: TreeContext, digits: string): TreeFrame | null;
  onUtterance(ctx: TreeContext, utterance: string): TreeFrame | null;
  onHoldTick(ctx: TreeContext): TreeFrame | null;
}

const dtmfTree: ScriptedPhoneTree = {
  id: 'dtmf-tree',
  label: 'DTMF Menu Tree',
  description: 'Multi-level press-number keypad menu leading through hold music to a named human.',
  onConnected(ctx) {
    ctx.stepIndex = 1;
    return {
      kind: 'DTMF_MENU',
      text: 'Thank you for calling Support. Press 1 for Billing, Press 2 for Technical Support, or Press 3 for Account Changes.',
      simAdvanceSec: 18,
    };
  },
  onDtmf(ctx, digits) {
    if (ctx.stepIndex === 1) {
      ctx.stepIndex = 2;
      return {
        kind: 'DTMF_MENU',
        text: `Option ${digits} selected. For general FAQ press 4, or press 0 to join the specialist hold queue.`,
        simAdvanceSec: 16,
      };
    }
    ctx.stepIndex = 3;
    return {
      kind: 'HOLD_MUSIC',
      text: '[Hold Music: Classical Loop] Please stay on the line, a billing specialist will be with you shortly.',
      simAdvanceSec: 95,
    };
  },
  onUtterance(_ctx, _utterance) {
    return null;
  },
  onHoldTick(ctx) {
    ctx.holdIterations += 1;
    if (ctx.holdIterations < 2) {
      return {
        kind: 'HOLD_MUSIC',
        text: '[Hold Music: Classical Loop] All representatives remain busy. Thank you for continuing to hold.',
        simAdvanceSec: 110,
      };
    }
    return {
      kind: 'HUMAN_VOICE',
      speakerName: 'Marcus Vance, Billing Specialist',
      text: 'Hello, this is Marcus Vance in Billing Resolution. Who am I speaking with today?',
      simAdvanceSec: 12,
    };
  },
};

const voiceAiTree: ScriptedPhoneTree = {
  id: 'voice-ai-tree',
  label: 'Voice AI Agent Tree',
  description: 'Company AI voice bot that pushes back twice before yielding to escalation phrases.',
  onConnected(ctx) {
    ctx.stepIndex = 1;
    return {
      kind: 'AGENT_VOICE',
      speakerName: 'Aria Automated Virtual Assistant',
      text: 'Hi! I am Aria, the automated virtual assistant. Tell me what you need so I can solve it without a wait.',
      simAdvanceSec: 14,
    };
  },
  onDtmf(_ctx, _digits) {
    return {
      kind: 'AGENT_VOICE',
      speakerName: 'Aria Automated Virtual Assistant',
      text: 'Keypad tones are disabled here. Please speak with me directly.',
      simAdvanceSec: 8,
    };
  },
  onUtterance(ctx, utterance) {
    const lower = utterance.toLowerCase();
    const hasEscalationPhrase =
      lower.includes('live human') ||
      lower.includes('human representative') ||
      lower.includes('formal escalation') ||
      lower.includes('senior specialist') ||
      lower.includes('supervisor');

    if (ctx.resistanceCount === 0) {
      ctx.resistanceCount = 1;
      return {
        kind: 'AGENT_VOICE',
        speakerName: 'Aria Automated Virtual Assistant',
        text: 'I understand you want help, and I can check most policies right here faster than waiting on hold. What seems to be the problem?',
        simAdvanceSec: 15,
      };
    }

    if (ctx.resistanceCount === 1 && !hasEscalationPhrase) {
      return {
        kind: 'AGENT_VOICE',
        speakerName: 'Aria Automated Virtual Assistant',
        text: 'Let me still try to handle that first before transferring you.',
        simAdvanceSec: 12,
      };
    }

    if (ctx.resistanceCount >= 1 && hasEscalationPhrase && ctx.stepIndex < 3) {
      ctx.stepIndex = 3;
      return {
        kind: 'HOLD_MUSIC',
        text: '[Transferring] Understood. Placing you into the senior specialist queue now. [Hold Music]',
        simAdvanceSec: 140,
      };
    }

    return null;
  },
  onHoldTick(ctx) {
    ctx.holdIterations += 1;
    if (ctx.holdIterations === 1) {
      return {
        kind: 'HUMAN_VOICE',
        speakerName: 'Elena Rostova, Senior Support',
        text: 'Hi, Elena Rostova here in Senior Escalations. Go ahead, how can I help?',
        simAdvanceSec: 15,
      };
    }
    return null;
  },
};

const authWallTree: ScriptedPhoneTree = {
  id: 'auth-wall-tree',
  label: 'Identity / Auth-Wall Tree',
  description: 'Navigates initial menu, then hits a customer PIN and account-number gate requiring the user.',
  onConnected(ctx) {
    ctx.stepIndex = 1;
    return {
      kind: 'DTMF_MENU',
      text: 'Welcome to Account Security. Press 1 for Personal Accounts or Press 2 for Business Accounts.',
      simAdvanceSec: 12,
    };
  },
  onDtmf(ctx, _digits) {
    ctx.stepIndex = 2;
    return {
      kind: 'AUTH_WALL',
      requiresUserAuth: true,
      text: 'Before we connect you, please enter or speak your 4-digit security PIN and 9-digit account number.',
      simAdvanceSec: 10,
    };
  },
  onUtterance(_ctx, _utterance) {
    return null;
  },
  onHoldTick(_ctx) {
    return null;
  },
};

const infiniteHoldTree: ScriptedPhoneTree = {
  id: 'infinite-hold-tree',
  label: 'Infinite Hold Tree',
  description: 'Plays hold music indefinitely until the per-call vigil cap terminates the wait.',
  onConnected(ctx) {
    ctx.stepIndex = 1;
    return {
      kind: 'DTMF_MENU',
      text: 'All lines are currently busy. Press 1 to remain in the priority hold queue.',
      simAdvanceSec: 12,
    };
  },
  onDtmf(ctx, _digits) {
    ctx.stepIndex = 2;
    return {
      kind: 'HOLD_MUSIC',
      text: '[Hold Music: Ambient Synth Loop] Your estimated wait time is greater than 90 minutes.',
      simAdvanceSec: 1800,
    };
  },
  onUtterance(_ctx, _utterance) {
    return null;
  },
  onHoldTick(ctx) {
    ctx.holdIterations += 1;
    return {
      kind: 'HOLD_MUSIC',
      text: '[Hold Music: Ambient Synth Loop] Thank you for holding. Your call will be answered in the order received.',
      simAdvanceSec: 1800,
    };
  },
};

const hangupTree: ScriptedPhoneTree = {
  id: 'hangup-tree',
  label: 'Remote Hangup Tree',
  description: 'Enters hold queue briefly, then the remote line drops the call unexpectedly.',
  onConnected(ctx) {
    ctx.stepIndex = 1;
    return {
      kind: 'DTMF_MENU',
      text: 'Thank you for calling Customer Care. Press 1 to speak with the next available agent.',
      simAdvanceSec: 10,
    };
  },
  onDtmf(ctx, _digits) {
    ctx.stepIndex = 2;
    return {
      kind: 'HOLD_MUSIC',
      text: '[Hold Music] Connecting you to the queue...',
      simAdvanceSec: 45,
    };
  },
  onUtterance(_ctx, _utterance) {
    return null;
  },
  onHoldTick(ctx) {
    ctx.ended = true;
    return {
      kind: 'HANGUP',
      hangupReason: 'Remote line announced high volume and disconnected.',
      text: 'Due to unusually high call volume, we cannot take your call right now. Please try again later. Goodbye.',
      simAdvanceSec: 8,
    };
  },
};

const TREE_REGISTRY: Record<TreeScenarioId, ScriptedPhoneTree> = {
  'dtmf-tree': dtmfTree,
  'voice-ai-tree': voiceAiTree,
  'auth-wall-tree': authWallTree,
  'infinite-hold-tree': infiniteHoldTree,
  'hangup-tree': hangupTree,
};

export function getScriptedTree(id: TreeScenarioId): ScriptedPhoneTree {
  return TREE_REGISTRY[id] || dtmfTree;
}

export function listScriptedTrees(): Array<{
  id: TreeScenarioId;
  label: string;
  description: string;
}> {
  return Object.values(TREE_REGISTRY).map((t) => ({
    id: t.id,
    label: t.label,
    description: t.description,
  }));
}
