const ordinaryPoses = ['posa-1', 'posa-2', 'posa-3', 'posa-4'];

export function mascotPose(date = new Date(), random = Math.random()): string {
  const day = date.getDate();
  if (date.getMonth() === 11 && day >= 22 && day <= 28) return 'natale';
  if (date.getDay() === 5) return 'venerdi';
  return ordinaryPoses[Math.floor(random * ordinaryPoses.length)];
}
