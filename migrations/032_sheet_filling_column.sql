-- «تمت التعبئة» in the course sheet: a column of its own between «تم الإعلان» and «تم الحفل».
-- Rows linked to a committee follow its `filling` stage (030); this column is for rows without one.
ALTER TABLE summer_course_rows ADD COLUMN IF NOT EXISTS filling BOOLEAN DEFAULT false;
