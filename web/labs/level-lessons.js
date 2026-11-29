/* Learn > Levels > Lessons: one list per level. Empty for now (Learn shows "Lessons are coming soon").
   To add a lesson, add an entry to its level's list; no other change is needed:
     { name: 'Fractions', blurb: 'What a fraction is, with pictures', lab: 'fractions' }   (opens that lab)
     { name: 'Photosynthesis', blurb: 'How plants make food', ask: 'Teach me photosynthesis' } (Cassie teaches it)
     { name: 'Read my PDF', blurb: 'Cassie reads it and explains it', go: 'pdf' }       (the app's own lesson action)
   An entry with neither lab nor ask asks Cassie to teach its name.
   Levels: pre (Nursery and Kindergarten), elem (Elementary), jhs (Junior High), shs (Senior High),
   college (College). Board and Licensure exams have their own folders (labs.js, from boardprep.js). */
export const LEVEL_LESSONS = {
  // (v356) the little ones' activities are their lessons (a level no longer lists simulations of its own)
  pre: [{ name: 'Trace letters', blurb: 'A to Z with your finger', lab: 'trace-letters' }, { name: 'Trace numbers', blurb: '0 to 10 with your finger', lab: 'trace-numbers' },
    { name: 'Count with me', blurb: 'Count things, one by one', lab: 'count' }, { name: 'Shapes and colours', blurb: 'Find the shape, name the colour', lab: 'shapes' }],
  elem: [],
  jhs: [],
  shs: [],
  college: [{ name: 'Read my PDF', blurb: 'Cassie reads it and explains it', go: 'pdf' }, { name: 'Research with citations', blurb: 'Real papers, cited', go: 'research' }, { name: 'Exam plan', blurb: 'A study plan up to your exam', go: 'plan' }],
};
